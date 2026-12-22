#!/usr/bin/env node
// P452: the production-isolation guard runs before any Host module is imported.
import "./production-isolation-test-guard.mjs";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import {
  chmodSync,
  closeSync,
  mkdirSync,
  mkdtempSync,
  openSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { createServer as createHttpServer } from "node:http";
import { createServer as createNetServer } from "node:net";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

import {
  readAccountBindingSummary,
  readConfig,
  writeCloudIdentity,
  writeConfig,
} from "./config.mjs";
import { hashDashboardPassword } from "./dashboard-password.mjs";
import { DashboardSessionStore } from "./dashboard-session-store.mjs";
import { FrpAgent, FRP_VERSION } from "./frp-agent.mjs";
import { isRemoteRevocationErrorCode } from "./host-account-binding.mjs";

const __dirname = dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = resolve(__dirname, "..");

const wait = (ms) => new Promise((r) => setTimeout(r, ms));

async function reserveFreePort() {
  const srv = createNetServer();
  await new Promise((done, fail) => {
    srv.once("error", fail);
    srv.listen(0, "127.0.0.1", done);
  });
  const { port } = srv.address();
  await new Promise((done) => srv.close(done));
  return port;
}

function withIsolatedConfigDir(configDir, fn) {
  const prev = process.env.OYSTERUN_CONFIG_DIR;
  process.env.OYSTERUN_CONFIG_DIR = configDir;
  try {
    return fn();
  } finally {
    if (prev === undefined) delete process.env.OYSTERUN_CONFIG_DIR;
    else process.env.OYSTERUN_CONFIG_DIR = prev;
  }
}

async function waitForHostReady(dashUrl, siteUrl, child, logPath, timeoutMs = 30_000) {
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    try {
      const [dRes, sRes] = await Promise.all([
        fetch(`${dashUrl}/health`),
        fetch(`${siteUrl}/health`),
      ]);
      if (dRes.ok && sRes.ok) return;
    } catch {}
    if (child.exitCode !== null || Date.now() > deadline) {
      throw new Error(`Isolated Host failed to become ready:\n${readFileSync(logPath, "utf8")}`);
    }
    await wait(100);
  }
}

function spawnIsolatedHost({ tempHome, configDir, browseRoot, port, sitePort, backendUrl, logPath, extraEnv = {} }) {
  const env = {};
  for (const [k, v] of Object.entries(process.env)) {
    if (!k.startsWith("OYSTERUN_")) env[k] = v;
  }
  Object.assign(env, {
    HOME: tempHome,
    OYSTERUN_CONFIG_DIR: configDir,
    OYSTERUN_PORT: String(port),
    OYSTERUN_SITE_PORT: String(sitePort),
    OYSTERUN_REPO_ROOT: REPO_ROOT,
    OYSTERUN_BOUNDARY_TEST: "1",
    OYSTERUN_DEFAULT_BROWSE_PATH: browseRoot,
    OYSTERUN_BACKEND_URL: backendUrl,
    OYSTERUN_ROUTEC_MATRIX_STORAGE_PATH: join(configDir, "matrix", "homeserver.db"),
    OYSTERUN_ROUTEC_MATRIX_MEDIA_ROOT: join(configDir, "matrix", "media"),
    ...extraEnv,
  });
  const logHandle = openSync(logPath, "a");
  const child = spawn(process.execPath, ["server.mjs"], {
    cwd: join(REPO_ROOT, "host-service"),
    env,
    stdio: ["ignore", logHandle, logHandle],
  });
  closeSync(logHandle);
  return child;
}

async function stopIsolatedHost(child) {
  if (!child || child.exitCode !== null) return;
  child.kill("SIGTERM");
  await new Promise((done) => {
    const t = setTimeout(() => {
      try {
        child.kill("SIGKILL");
      } catch {}
      done();
    }, 5000);
    child.once("exit", () => {
      clearTimeout(t);
      done();
    });
  });
}

function makeFakeRoute({ hostId = "h-r7test000000001", routeToken = "abcd2345efgh6723", routeEpoch = 1, customName = null } = {}) {
  const managedEndpoint = `https://h-${routeToken}.tunnel.oysterun.com`;
  const customEndpoint = customName ? `https://${customName}.tunnel.oysterun.com` : null;
  return {
    host_id: hostId,
    route_id: `route-${hostId}`,
    route_token: routeToken,
    route_epoch: routeEpoch,
    managed_endpoint: managedEndpoint,
    managed_hostname: `h-${routeToken}.tunnel.oysterun.com`,
    custom_name: customName,
    custom_endpoint: customEndpoint,
    public_endpoint: customEndpoint || managedEndpoint,
    status: "healthy",
    healthy: true,
    connector_last_seen_at: new Date().toISOString(),
  };
}

function makeFakeCredential({ hostId = "h-r7test000000001", routeId = "route-h-r7test000000001", routeEpoch = 1, seq = 1 } = {}) {
  return {
    credential_kind: "connector",
    credential: `synthetic-connector-cred-${seq}`,
    credential_id: `synthetic-cred-id-${seq}`,
    host_id: hostId,
    route_id: routeId,
    route_epoch: routeEpoch,
    expires_at: new Date(Date.now() + 60 * 60 * 1000).toISOString(),
  };
}

test("R7-B2 T1: FrpAgent immediately revokes and halts with zero reconnect loop when POST /host/route returns 403 account_suspended or unbind/deletion codes after heartbeat 403 connectivity_credential_revoked", async (t) => {
  const cases = [
    {
      name: "E5 account_suspended plain string detail + X-Oysterun-Error-Code header",
      headers: { "Content-Type": "application/json", "X-Oysterun-Error-Code": "account_suspended" },
      body: { detail: "account_suspended" },
      expectedCode: "account_suspended",
    },
    {
      name: "E5 account_suspended shadowed by generic X-Oysterun-Error-Code: http_403",
      headers: { "Content-Type": "application/json", "X-Oysterun-Error-Code": "http_403" },
      body: { detail: "account_suspended" },
      expectedCode: "account_suspended",
    },
    {
      name: "E5 account_suspended structured detail object",
      headers: { "Content-Type": "application/json", "X-Oysterun-Error-Code": "http_403" },
      body: { detail: { error_code: "account_suspended", message: "This Oysterun account is suspended." } },
      expectedCode: "account_suspended",
    },
    {
      name: "E6/E7 account_required_for_managed_tunnel on route",
      headers: { "Content-Type": "application/json", "X-Oysterun-Error-Code": "account_required_for_managed_tunnel" },
      body: { detail: "account_required_for_managed_tunnel" },
      expectedCode: "account_required_for_managed_tunnel",
    },
    {
      name: "E7 account_not_active on route",
      headers: { "Content-Type": "application/json", "X-Oysterun-Error-Code": "account_not_active" },
      body: { detail: "account_not_active" },
      expectedCode: "account_not_active",
    },
    {
      name: "host_deprovisioned on route",
      headers: { "Content-Type": "application/json", "X-Oysterun-Error-Code": "host_deprovisioned" },
      body: { detail: "host_deprovisioned" },
      expectedCode: "host_deprovisioned",
    },
  ];

  assert.equal(isRemoteRevocationErrorCode("account_suspended"), true);

  for (const tc of cases) {
    const dir = mkdtempSync(join(tmpdir(), "r7-b2-route-"));
    t.after(() => rmSync(dir, { recursive: true, force: true }));

    let heartbeatCount = 0;
    let routeCount = 0;
    let credCount = 0;
    let disconnectCount = 0;

    const fakeCloud = createHttpServer((req, res) => {
      const u = new URL(req.url, "http://127.0.0.1");
      if (u.pathname === "/api/connectivity/connector/heartbeat" && req.method === "POST") {
        heartbeatCount += 1;
        res.writeHead(403, {
          "Content-Type": "application/json",
          "X-Oysterun-Error-Code": "http_403",
        });
        res.end(JSON.stringify({ detail: "connectivity_credential_revoked" }));
        return;
      }
      if (u.pathname === "/api/connectivity/host/route" && req.method === "POST") {
        routeCount += 1;
        res.writeHead(403, tc.headers);
        res.end(JSON.stringify(tc.body));
        return;
      }
      if (u.pathname === "/api/connectivity/host/connector-credential" && req.method === "POST") {
        credCount += 1;
        res.writeHead(500, { "Content-Type": "application/json" });
        res.end(JSON.stringify({ detail: "should_not_be_reached" }));
        return;
      }
      if (u.pathname === "/api/connectivity/connector/disconnect" && req.method === "POST") {
        disconnectCount += 1;
        res.writeHead(403, { "Content-Type": "application/json" });
        res.end(JSON.stringify({ detail: "connectivity_credential_revoked" }));
        return;
      }
      res.writeHead(404, { "Content-Type": "application/json" });
      res.end(JSON.stringify({ detail: "not_found" }));
    });
    await new Promise((done) => fakeCloud.listen(0, "127.0.0.1", done));
    t.after(() => new Promise((done) => fakeCloud.close(done)));

    const revokedEvents = [];
    const agent = new FrpAgent({
      deviceId: "h-r7test000000001",
      backendUrl: `http://127.0.0.1:${fakeCloud.address().port}`,
      localPort: 9901,
      heartbeatInterval: 60_000,
      deviceToken: "synthetic-device-token",
      configDir: dir,
      onRevoked: (info) => revokedEvents.push(info),
    });
    agent.route = {
      hostId: "h-r7test000000001",
      routeId: "route-h-r7test000000001",
      routeToken: "abcd2345efgh6723",
      routeEpoch: 1,
      managedEndpoint: "https://h-abcd2345efgh6723.tunnel.oysterun.com",
      managedHostname: "h-abcd2345efgh6723.tunnel.oysterun.com",
      status: "healthy",
      healthy: true,
    };
    agent.connectorCredential = "synthetic-cred-old";
    agent.connectorInstanceId = "synthetic-conn-1";
    agent.credentialExpiresAtMs = Date.now() + 60 * 60 * 1000;
    agent._alive = true;
    agent._startHeartbeat();

    await agent._sendHeartbeat();

    assert.equal(revokedEvents.length, 1, `${tc.name}: must fire onRevoked exactly once`);
    assert.equal(revokedEvents[0].code, tc.expectedCode, `${tc.name}: revoked code mismatch`);
    assert.equal(agent.status.revoked_code, tc.expectedCode, `${tc.name}: status.revoked_code mismatch`);
    assert.equal(agent._stopping, true, `${tc.name}: agent must enter _stopping=true`);
    assert.equal(agent._heartbeatTimer, null, `${tc.name}: heartbeat timer must be cleared`);
    assert.equal(agent._heartbeatRetryTimer, null, `${tc.name}: heartbeat retry timer must be cleared`);
    assert.equal(agent._credentialRefreshTimer, null, `${tc.name}: credential refresh timer must be cleared`);
    assert.equal(agent._restartTimer, null, `${tc.name}: restart timer must be null`);
    assert.equal(heartbeatCount, 1, `${tc.name}: single heartbeat`);
    assert.equal(routeCount, 1, `${tc.name}: single route check`);
    assert.equal(credCount, 0, `${tc.name}: must not call connector-credential after route 403`);

    // Verify zero reconnect loop after revocation.
    await wait(120);
    assert.equal(heartbeatCount, 1, `${tc.name}: zero post-revocation heartbeats`);
    assert.equal(routeCount, 1, `${tc.name}: zero post-revocation route retries`);
    assert.equal(disconnectCount, 0, `${tc.name}: must not waste disconnect POST on already-revoked credential`);
  }

  assert.equal(isRemoteRevocationErrorCode("account_not_active"), true);
  assert.equal(isRemoteRevocationErrorCode("host_deprovisioned"), true);

  // Also test scheduled credential refresh timer hitting POST /host/route -> 403 account_suspended:
  // must immediately revoke and NOT reschedule _credentialRefreshTimer!
  const schedDir = mkdtempSync(join(tmpdir(), "r7-b2-sched-"));
  t.after(() => rmSync(schedDir, { recursive: true, force: true }));
  let schedRouteCount = 0;
  const schedCloud = createHttpServer((req, res) => {
    const u = new URL(req.url, "http://127.0.0.1");
    if (u.pathname === "/api/connectivity/host/route" && req.method === "POST") {
      schedRouteCount += 1;
      res.writeHead(403, {
        "Content-Type": "application/json",
        "X-Oysterun-Error-Code": "account_suspended",
      });
      res.end(JSON.stringify({ detail: "account_suspended" }));
      return;
    }
    res.writeHead(404, { "Content-Type": "application/json" });
    res.end(JSON.stringify({ detail: "not_found" }));
  });
  await new Promise((done) => schedCloud.listen(0, "127.0.0.1", done));
  t.after(() => new Promise((done) => schedCloud.close(done)));

  const schedRevoked = [];
  const schedAgent = new FrpAgent({
    deviceId: "h-r7test000000001",
    backendUrl: `http://127.0.0.1:${schedCloud.address().port}`,
    localPort: 9901,
    heartbeatInterval: 60_000,
    credentialRefreshRetryMs: 25,
    deviceToken: "synthetic-device-token",
    configDir: schedDir,
    onRevoked: (info) => schedRevoked.push(info),
  });
  schedAgent.credentialExpiresAtMs = Date.now() + 60_000;
  schedAgent._scheduleCredentialRefresh(10);
  await wait(150);
  assert.equal(schedRevoked.length, 1, "scheduled refresh 403 account_suspended must trigger onRevoked once");
  assert.equal(schedRevoked[0].code, "account_suspended");
  assert.equal(schedAgent._stopping, true);
  assert.equal(schedAgent._credentialRefreshTimer, null, "scheduled refresh must NOT reschedule after 403 revocation");
  assert.equal(schedRouteCount, 1, "scheduled refresh must NOT retry POST /host/route after 403 revocation");
});

test("R7-B3 T2: FrpAgent detects revocation within 15s bound (both in-process notify and out-of-process CLI DB change) while keeping 60s heartbeat and zero user traffic", async (t) => {
  // Verify default heartbeat stays 60s and default presenceWatchWaitSeconds fits well inside 15s operational cutoff.
  const defaultAgent = new FrpAgent({
    deviceId: "h-r7defaults00001",
    backendUrl: "https://api.oysterun.com",
    localPort: 9902,
    deviceToken: "synthetic-device-token",
  });
  assert.equal(defaultAgent.heartbeatInterval, 60_000, "heartbeatInterval must stay 60s (no broad heartbeat polling)");
  assert.ok(
    typeof defaultAgent.presenceWatchWaitSeconds === "number" &&
      defaultAgent.presenceWatchWaitSeconds > 0 &&
      defaultAgent.presenceWatchWaitSeconds <= 10,
    `presenceWatchWaitSeconds must be in (0, 10] to stay comfortably under 15s CLI cutoff, got ${defaultAgent.presenceWatchWaitSeconds}`
  );

  // Subcase 2A: In-process wake (E6 unbind / E7 account deletion) wakes /route-presence/.../wait immediately.
  {
    const dir = mkdtempSync(join(tmpdir(), "r7-b3-inproc-"));
    t.after(() => rmSync(dir, { recursive: true, force: true }));

    let presenceRev = 1;
    let routeStatus = "healthy";
    let revoked = false;
    let waitCalls = 0;
    let heartbeatCalls = 0;
    const activeWaiters = new Set();

    const fakeCloud = createHttpServer((req, res) => {
      const u = new URL(req.url, "http://127.0.0.1");
      if (u.pathname === "/api/connectivity/connector/heartbeat" && req.method === "POST") {
        heartbeatCalls += 1;
        if (revoked) {
          res.writeHead(403, { "Content-Type": "application/json", "X-Oysterun-Error-Code": "http_403" });
          res.end(JSON.stringify({ detail: "connectivity_credential_revoked" }));
          return;
        }
        res.writeHead(200, { "Content-Type": "application/json" });
        res.end(
          JSON.stringify({
            host_id: "h-r7b3inproc0001",
            route_id: "route-h-r7b3inproc0001",
            route_epoch: 1,
            status: "healthy",
            presence_revision: presenceRev,
            connector_last_seen_at: new Date().toISOString(),
          })
        );
        return;
      }
      if (u.pathname === "/api/connectivity/host/route" && req.method === "POST") {
        if (revoked) {
          res.writeHead(403, {
            "Content-Type": "application/json",
            "X-Oysterun-Error-Code": "account_required_for_managed_tunnel",
          });
          res.end(JSON.stringify({ detail: "account_required_for_managed_tunnel" }));
          return;
        }
        res.writeHead(200, { "Content-Type": "application/json" });
        res.end(JSON.stringify(makeFakeRoute({ hostId: "h-r7b3inproc0001", routeToken: "abcd2345inproc23" })));
        return;
      }
      if (u.pathname === "/api/connectivity/route-presence/abcd2345inproc23/wait" && req.method === "GET") {
        waitCalls += 1;
        const afterRev = Number(u.searchParams.get("after_revision"));
        const waitSec = Number(u.searchParams.get("wait_seconds"));
        assert.ok(waitSec > 0 && waitSec <= 55, `wait_seconds must be within Cloud (0, 55] bound, got ${waitSec}`);
        if (presenceRev !== afterRev) {
          res.writeHead(200, { "Content-Type": "application/json" });
          res.end(
            JSON.stringify({
              route_status: routeStatus,
              route_available: routeStatus === "healthy",
              presence_revision: presenceRev,
              changed: true,
              wait_timed_out: false,
            })
          );
          return;
        }
        const entry = {
          wake: () => {
            if (res.writableEnded) return;
            clearTimeout(entry.timer);
            activeWaiters.delete(entry);
            res.writeHead(200, { "Content-Type": "application/json" });
            res.end(
              JSON.stringify({
                route_status: routeStatus,
                route_available: routeStatus === "healthy",
                presence_revision: presenceRev,
                changed: presenceRev !== afterRev,
                wait_timed_out: false,
              })
            );
          },
          timer: null,
        };
        entry.timer = setTimeout(() => {
          activeWaiters.delete(entry);
          if (res.writableEnded) return;
          res.writeHead(200, { "Content-Type": "application/json" });
          res.end(
            JSON.stringify({
              route_status: routeStatus,
              route_available: routeStatus === "healthy",
              presence_revision: presenceRev,
              changed: presenceRev !== afterRev,
              wait_timed_out: presenceRev === afterRev,
            })
          );
        }, Math.round(waitSec * 1000));
        req.once("close", () => {
          clearTimeout(entry.timer);
          activeWaiters.delete(entry);
        });
        activeWaiters.add(entry);
        return;
      }
      res.writeHead(404, { "Content-Type": "application/json" });
      res.end(JSON.stringify({ detail: "not_found" }));
    });
    await new Promise((done) => fakeCloud.listen(0, "127.0.0.1", done));
    t.after(() => {
      for (const w of activeWaiters) clearTimeout(w.timer);
      return new Promise((done) => fakeCloud.close(done));
    });

    const revokedEvents = [];
    const agent = new FrpAgent({
      deviceId: "h-r7b3inproc0001",
      backendUrl: `http://127.0.0.1:${fakeCloud.address().port}`,
      localPort: 9902,
      heartbeatInterval: 60_000,
      deviceToken: "synthetic-device-token",
      configDir: dir,
      onRevoked: (info) => revokedEvents.push({ ...info, atMs: Date.now() }),
    });
    agent.route = {
      hostId: "h-r7b3inproc0001",
      routeId: "route-h-r7b3inproc0001",
      routeToken: "abcd2345inproc23",
      routeEpoch: 1,
      managedEndpoint: "https://h-abcd2345inproc23.tunnel.oysterun.com",
      managedHostname: "h-abcd2345inproc23.tunnel.oysterun.com",
      status: "healthy",
      healthy: true,
    };
    agent.connectorCredential = "synthetic-cred-1";
    agent.connectorInstanceId = "synthetic-conn-inproc";
    agent._alive = true;
    agent._startHeartbeat();
    await agent._sendHeartbeat();

    // Wait for long-poll watcher to park on Cloud /route-presence/.../wait.
    const parkDeadline = Date.now() + 2_000;
    while (activeWaiters.size === 0 && Date.now() < parkDeadline) await wait(20);
    assert.equal(activeWaiters.size, 1, "FrpAgent must park a single route-presence long-poll after initial heartbeat");

    // Trigger in-process Cloud revocation (like E6 unbind) with ~59s left on the 60s heartbeat timer.
    const t0 = Date.now();
    revoked = true;
    routeStatus = "disconnected";
    presenceRev += 1;
    for (const w of [...activeWaiters]) w.wake();

    const revokeDeadline = Date.now() + 3_000;
    while (revokedEvents.length === 0 && Date.now() < revokeDeadline) await wait(20);
    assert.equal(revokedEvents.length, 1, "in-process revocation must trigger FrpAgent teardown immediately");
    const elapsedMs = revokedEvents[0].atMs - t0;
    assert.ok(elapsedMs < 2_000, `in-process revocation must complete far under 15s (got ${elapsedMs}ms)`);
    assert.equal(revokedEvents[0].code, "account_required_for_managed_tunnel");
    assert.equal(agent._stopping, true);

    const waitCallsAtTeardown = waitCalls;
    const heartbeatCallsAtTeardown = heartbeatCalls;
    await wait(150);
    assert.equal(waitCalls, waitCallsAtTeardown, "zero presence long-polls after teardown");
    assert.equal(heartbeatCalls, heartbeatCallsAtTeardown, "zero heartbeats after teardown");
  }

  // Subcase 2B: Out-of-process CLI revocation (E4 host_abuse, no in-process notify) detected at wait_seconds timeout.
  {
    const dir = mkdtempSync(join(tmpdir(), "r7-b3-cli-"));
    t.after(() => rmSync(dir, { recursive: true, force: true }));

    let presenceRev = 1;
    let routeStatus = "healthy";
    let revoked = false;
    let waitCalls = 0;
    let activeTimers = [];

    const fakeCloud = createHttpServer((req, res) => {
      const u = new URL(req.url, "http://127.0.0.1");
      if (u.pathname === "/api/connectivity/connector/heartbeat" && req.method === "POST") {
        if (revoked) {
          res.writeHead(403, { "Content-Type": "application/json", "X-Oysterun-Error-Code": "http_403" });
          res.end(JSON.stringify({ detail: "connectivity_credential_revoked" }));
          return;
        }
        res.writeHead(200, { "Content-Type": "application/json" });
        res.end(
          JSON.stringify({
            host_id: "h-r7b3cli0000001",
            route_id: "route-h-r7b3cli0000001",
            route_epoch: 1,
            status: "healthy",
            presence_revision: presenceRev,
            connector_last_seen_at: new Date().toISOString(),
          })
        );
        return;
      }
      if (u.pathname === "/api/connectivity/host/route" && req.method === "POST") {
        // E4 host_abuse: POST /host/route succeeds (check_host_suspension=False), then /connector-credential returns 403!
        res.writeHead(200, { "Content-Type": "application/json" });
        res.end(
          JSON.stringify({
            ...makeFakeRoute({ hostId: "h-r7b3cli0000001", routeToken: "abcd2345clipath2", routeEpoch: revoked ? 2 : 1 }),
            status: revoked ? "disconnected" : "healthy",
            healthy: !revoked,
          })
        );
        return;
      }
      if (u.pathname === "/api/connectivity/host/connector-credential" && req.method === "POST") {
        if (revoked) {
          res.writeHead(403, { "Content-Type": "application/json", "X-Oysterun-Error-Code": "http_403" });
          res.end(JSON.stringify({ detail: "connectivity_route_suspended" }));
          return;
        }
        res.writeHead(200, { "Content-Type": "application/json" });
        res.end(JSON.stringify(makeFakeCredential({ hostId: "h-r7b3cli0000001", routeId: "route-h-r7b3cli0000001" })));
        return;
      }
      if (u.pathname === "/api/connectivity/route-presence/abcd2345clipath2/wait" && req.method === "GET") {
        waitCalls += 1;
        const afterRev = Number(u.searchParams.get("after_revision"));
        const waitSec = Number(u.searchParams.get("wait_seconds"));
        // Out-of-process CLI never wakes the in-process notifier; DB is re-read when wait_seconds expires.
        const timer = setTimeout(() => {
          if (res.writableEnded) return;
          res.writeHead(200, { "Content-Type": "application/json" });
          res.end(
            JSON.stringify({
              route_status: routeStatus,
              route_available: routeStatus === "healthy",
              presence_revision: presenceRev,
              changed: presenceRev !== afterRev,
              wait_timed_out: presenceRev === afterRev,
            })
          );
        }, Math.round(waitSec * 1000));
        activeTimers.push(timer);
        req.once("close", () => clearTimeout(timer));
        return;
      }
      res.writeHead(404, { "Content-Type": "application/json" });
      res.end(JSON.stringify({ detail: "not_found" }));
    });
    await new Promise((done) => fakeCloud.listen(0, "127.0.0.1", done));
    t.after(() => {
      for (const timer of activeTimers) clearTimeout(timer);
      fakeCloud.closeAllConnections?.();
      return new Promise((done) => fakeCloud.close(done));
    });

    const revokedEvents = [];
    const agent = new FrpAgent({
      deviceId: "h-r7b3cli0000001",
      backendUrl: `http://127.0.0.1:${fakeCloud.address().port}`,
      localPort: 9902,
      heartbeatInterval: 60_000,
      presenceWatchWaitSeconds: 0.3,
      deviceToken: "synthetic-device-token",
      configDir: dir,
      onRevoked: (info) => revokedEvents.push({ ...info, atMs: Date.now() }),
    });
    agent.route = {
      hostId: "h-r7b3cli0000001",
      routeId: "route-h-r7b3cli0000001",
      routeToken: "abcd2345clipath2",
      routeEpoch: 1,
      managedEndpoint: "https://h-abcd2345clipath2.tunnel.oysterun.com",
      managedHostname: "h-abcd2345clipath2.tunnel.oysterun.com",
      status: "healthy",
      healthy: true,
    };
    agent.connectorCredential = "synthetic-cred-cli-1";
    agent.connectorInstanceId = "synthetic-conn-cli";
    agent._alive = true;
    agent._startHeartbeat();
    await agent._sendHeartbeat();

    // Wait until /wait is in flight, then mutate DB state without waking in-process notifier.
    const startDeadline = Date.now() + 1_500;
    while (waitCalls === 0 && Date.now() < startDeadline) await wait(20);
    assert.ok(waitCalls >= 1, "presence watch must issue /route-presence/.../wait");

    const t0 = Date.now();
    revoked = true;
    routeStatus = "disconnected";
    presenceRev += 1;

    const revokeDeadline = Date.now() + 2_000;
    while (revokedEvents.length === 0 && Date.now() < revokeDeadline) await wait(20);
    assert.equal(revokedEvents.length, 1, "out-of-process CLI revocation must be detected when wait_seconds re-reads DB");
    assert.equal(revokedEvents[0].code, "connectivity_route_suspended");
    assert.ok(revokedEvents[0].atMs - t0 < 1_500, "must complete shortly after wait_seconds expires (not 60s heartbeat)");
    const waitsAtTeardown = waitCalls;
    await wait(500);
    assert.equal(waitCalls, waitsAtTeardown, "zero further /wait calls after teardown");
  }
});

test("R7-B2/B3 T3: Preserves ordinary P568 credential rotation, unaffected healthy/E1-E3 scopes, transient stale recovery, legacy 404 /wait, and transient 503 /wait", async (t) => {
  // 3A: Ordinary P568 custom-name rotation (heartbeat 403 connectivity_credential_revoked -> route 200 + cred 200) -> ZERO false revocation.
  {
    const dir = mkdtempSync(join(tmpdir(), "r7-t3-rot-"));
    t.after(() => rmSync(dir, { recursive: true, force: true }));
    let heartbeatCalls = 0;
    let routeCalls = 0;
    let credCalls = 0;
    const fakeCloud = createHttpServer((req, res) => {
      const u = new URL(req.url, "http://127.0.0.1");
      if (u.pathname === "/api/connectivity/connector/heartbeat" && req.method === "POST") {
        heartbeatCalls += 1;
        if (heartbeatCalls === 1) {
          res.writeHead(403, { "Content-Type": "application/json", "X-Oysterun-Error-Code": "http_403" });
          res.end(JSON.stringify({ detail: "connectivity_credential_revoked" }));
          return;
        }
        res.writeHead(200, { "Content-Type": "application/json" });
        res.end(
          JSON.stringify({
            host_id: "h-r7t3rot0000001",
            route_id: "route-h-r7t3rot0000001",
            route_epoch: 1,
            status: "healthy",
            connector_last_seen_at: new Date().toISOString(),
          })
        );
        return;
      }
      if (u.pathname === "/api/connectivity/host/route" && req.method === "POST") {
        routeCalls += 1;
        res.writeHead(200, { "Content-Type": "application/json" });
        res.end(JSON.stringify(makeFakeRoute({ hostId: "h-r7t3rot0000001", routeToken: "abcd2345rot23456", customName: "studio-new" })));
        return;
      }
      if (u.pathname === "/api/connectivity/host/connector-credential" && req.method === "POST") {
        credCalls += 1;
        res.writeHead(200, { "Content-Type": "application/json" });
        res.end(JSON.stringify(makeFakeCredential({ hostId: "h-r7t3rot0000001", routeId: "route-h-r7t3rot0000001", seq: 2 })));
        return;
      }
      res.writeHead(404, { "Content-Type": "application/json" });
      res.end(JSON.stringify({ detail: "not_found" }));
    });
    await new Promise((done) => fakeCloud.listen(0, "127.0.0.1", done));
    t.after(() => new Promise((done) => fakeCloud.close(done)));

    const revokedEvents = [];
    const agent = new FrpAgent({
      deviceId: "h-r7t3rot0000001",
      backendUrl: `http://127.0.0.1:${fakeCloud.address().port}`,
      localPort: 9903,
      heartbeatInterval: 60_000,
      deviceToken: "synthetic-device-token",
      configDir: dir,
      onRevoked: (info) => revokedEvents.push(info),
    });
    agent._writeConfig = async () => {};
    agent.route = {
      hostId: "h-r7t3rot0000001",
      routeId: "route-h-r7t3rot0000001",
      routeToken: "abcd2345rot23456",
      routeEpoch: 1,
      managedEndpoint: "https://h-abcd2345rot23456.tunnel.oysterun.com",
      managedHostname: "h-abcd2345rot23456.tunnel.oysterun.com",
      customName: null,
      customHostname: null,
      publicEndpoint: "https://h-abcd2345rot23456.tunnel.oysterun.com",
      status: "healthy",
      healthy: true,
    };
    agent.connectorCredential = "synthetic-cred-old";
    agent._alive = true;
    await agent._sendHeartbeat();
    assert.equal(revokedEvents.length, 0, "ordinary credential rotation must NOT trigger revocation");
    assert.equal(agent._stopping, false);
    assert.equal(routeCalls, 1);
    assert.equal(credCalls, 1);
    assert.equal(agent.connectorCredential, "synthetic-connector-cred-2");
    assert.equal(agent.route.customName, "studio-new");
    agent.stop();
  }

  // 3B + 3C: Healthy timeout (E1/E2/E3 unchanged) triggers zero spurious heartbeats; transient stale route triggers heartbeat and recovers cleanly with zero teardown.
  {
    const dir = mkdtempSync(join(tmpdir(), "r7-t3-stale-"));
    t.after(() => rmSync(dir, { recursive: true, force: true }));
    let presenceRev = 1;
    let routeStatus = "healthy";
    let heartbeatCalls = 0;
    let waitCalls = 0;

    const fakeCloud = createHttpServer((req, res) => {
      const u = new URL(req.url, "http://127.0.0.1");
      if (u.pathname === "/api/connectivity/connector/heartbeat" && req.method === "POST") {
        heartbeatCalls += 1;
        if (routeStatus !== "healthy") {
          routeStatus = "healthy";
          presenceRev += 1;
        }
        res.writeHead(200, { "Content-Type": "application/json" });
        res.end(
          JSON.stringify({
            host_id: "h-r7t3stale00001",
            route_id: "route-h-r7t3stale00001",
            route_epoch: 1,
            status: "healthy",
            presence_revision: presenceRev,
            connector_last_seen_at: new Date().toISOString(),
          })
        );
        return;
      }
      if (u.pathname === "/api/connectivity/route-presence/abcd2345stale234/wait" && req.method === "GET") {
        waitCalls += 1;
        const afterRev = Number(u.searchParams.get("after_revision"));
        if (waitCalls === 1) {
          // Healthy timeout (E1/E2/E3 unaffected).
          res.writeHead(200, { "Content-Type": "application/json" });
          res.end(
            JSON.stringify({
              route_status: "healthy",
              route_available: true,
              presence_revision: presenceRev,
              changed: false,
              wait_timed_out: true,
            })
          );
          return;
        }
        if (waitCalls === 2) {
          // Transient stale route (not revoked).
          routeStatus = "stale";
          presenceRev += 1;
          res.writeHead(200, { "Content-Type": "application/json" });
          res.end(
            JSON.stringify({
              route_status: "stale",
              route_available: false,
              presence_revision: presenceRev,
              changed: presenceRev !== afterRev,
              wait_timed_out: false,
            })
          );
          return;
        }
        const timer = setTimeout(() => {
          if (res.writableEnded) return;
          res.writeHead(200, { "Content-Type": "application/json" });
          res.end(
            JSON.stringify({
              route_status: "healthy",
              route_available: true,
              presence_revision: presenceRev,
              changed: false,
              wait_timed_out: true,
            })
          );
        }, 500);
        req.once("close", () => clearTimeout(timer));
        return;
      }
      res.writeHead(404, { "Content-Type": "application/json" });
      res.end(JSON.stringify({ detail: "not_found" }));
    });
    await new Promise((done) => fakeCloud.listen(0, "127.0.0.1", done));
    t.after(() => new Promise((done) => fakeCloud.close(done)));

    const revokedEvents = [];
    const agent = new FrpAgent({
      deviceId: "h-r7t3stale00001",
      backendUrl: `http://127.0.0.1:${fakeCloud.address().port}`,
      localPort: 9903,
      heartbeatInterval: 60_000,
      presenceWatchWaitSeconds: 0.2,
      deviceToken: "synthetic-device-token",
      configDir: dir,
      onRevoked: (info) => revokedEvents.push(info),
    });
    agent.route = {
      hostId: "h-r7t3stale00001",
      routeId: "route-h-r7t3stale00001",
      routeToken: "abcd2345stale234",
      routeEpoch: 1,
      managedEndpoint: "https://h-abcd2345stale234.tunnel.oysterun.com",
      managedHostname: "h-abcd2345stale234.tunnel.oysterun.com",
      status: "healthy",
      healthy: true,
    };
    agent.connectorCredential = "synthetic-cred-stale";
    agent._alive = true;
    agent._startHeartbeat();
    await agent._sendHeartbeat();
    const deadline = Date.now() + 2_000;
    while (heartbeatCalls < 2 && Date.now() < deadline) await wait(20);
    assert.equal(heartbeatCalls, 2, "initial heartbeat + 1 recovery heartbeat on stale route (none on healthy timeout)");
    assert.equal(revokedEvents.length, 0, "transient stale recovery must NEVER trigger false revocation");
    assert.equal(agent._stopping, false);
    assert.equal(agent._alive, true);
    assert.equal(agent._presenceRevision, 3, "presence revision must advance after recovery heartbeat");
    agent.stop();
  }

  // 3D: Legacy/mock Cloud returning 404 on /route-presence/.../wait stops watcher cleanly without teardown or loop.
  {
    const dir = mkdtempSync(join(tmpdir(), "r7-t3-404-"));
    t.after(() => rmSync(dir, { recursive: true, force: true }));
    let waitCalls = 0;
    const fakeCloud = createHttpServer((req, res) => {
      const u = new URL(req.url, "http://127.0.0.1");
      if (u.pathname === "/api/connectivity/connector/heartbeat" && req.method === "POST") {
        res.writeHead(200, { "Content-Type": "application/json" });
        res.end(
          JSON.stringify({
            host_id: "h-r7t34040000001",
            route_id: "route-h-r7t34040000001",
            route_epoch: 1,
            status: "healthy",
            presence_revision: 1,
            connector_last_seen_at: new Date().toISOString(),
          })
        );
        return;
      }
      if (u.pathname.startsWith("/api/connectivity/route-presence/")) {
        waitCalls += 1;
        res.writeHead(404, { "Content-Type": "application/json" });
        res.end(JSON.stringify({ detail: "not_found" }));
        return;
      }
      res.writeHead(404, { "Content-Type": "application/json" });
      res.end(JSON.stringify({ detail: "not_found" }));
    });
    await new Promise((done) => fakeCloud.listen(0, "127.0.0.1", done));
    t.after(() => new Promise((done) => fakeCloud.close(done)));

    const revokedEvents = [];
    const agent = new FrpAgent({
      deviceId: "h-r7t34040000001",
      backendUrl: `http://127.0.0.1:${fakeCloud.address().port}`,
      localPort: 9903,
      heartbeatInterval: 60_000,
      presenceWatchRetryMs: 25,
      deviceToken: "synthetic-device-token",
      configDir: dir,
      onRevoked: (info) => revokedEvents.push(info),
    });
    agent.route = {
      hostId: "h-r7t34040000001",
      routeId: "route-h-r7t34040000001",
      routeToken: "abcd2345legacy23",
      routeEpoch: 1,
      managedEndpoint: "https://h-abcd2345legacy23.tunnel.oysterun.com",
      managedHostname: "h-abcd2345legacy23.tunnel.oysterun.com",
      status: "healthy",
      healthy: true,
    };
    agent.connectorCredential = "synthetic-cred-404";
    agent._alive = true;
    agent._startHeartbeat();
    await agent._sendHeartbeat();
    await wait(150);
    assert.equal(waitCalls, 1, "404 on /route-presence/.../wait must disable watcher cleanly without retry loop");
    assert.equal(revokedEvents.length, 0);
    assert.equal(agent._stopping, false);
    agent.stop();
  }

  // 3E: Transient 503 on /route-presence/.../wait backs off exponentially with bounded calls, never revokes, and resets failures on valid 200 recovery.
  {
    const dir = mkdtempSync(join(tmpdir(), "r7-t3-503-"));
    t.after(() => rmSync(dir, { recursive: true, force: true }));
    const waitTimes = [];
    const activeTimers = [];
    const fakeCloud = createHttpServer((req, res) => {
      const u = new URL(req.url, "http://127.0.0.1");
      if (u.pathname === "/api/connectivity/connector/heartbeat" && req.method === "POST") {
        res.writeHead(200, { "Content-Type": "application/json" });
        res.end(
          JSON.stringify({
            host_id: "h-r7t35030000001",
            route_id: "route-h-r7t35030000001",
            route_epoch: 1,
            status: "healthy",
            presence_revision: 1,
            connector_last_seen_at: new Date().toISOString(),
          })
        );
        return;
      }
      if (u.pathname === "/api/connectivity/route-presence/abcd2345retry503/wait" && req.method === "GET") {
        waitTimes.push(Date.now());
        if (waitTimes.length <= 2) {
          res.writeHead(503, { "Content-Type": "application/json" });
          res.end(JSON.stringify({ detail: "service_unavailable" }));
          return;
        }
        const timer = setTimeout(() => {
          if (res.writableEnded) return;
          res.writeHead(200, { "Content-Type": "application/json" });
          res.end(
            JSON.stringify({
              route_status: "healthy",
              route_available: true,
              presence_revision: 1,
              changed: false,
              wait_timed_out: true,
            })
          );
        }, waitTimes.length === 3 ? 10 : 500);
        activeTimers.push(timer);
        req.once("close", () => clearTimeout(timer));
        return;
      }
      res.writeHead(404, { "Content-Type": "application/json" });
      res.end(JSON.stringify({ detail: "not_found" }));
    });
    await new Promise((done) => fakeCloud.listen(0, "127.0.0.1", done));
    t.after(() => {
      for (const timer of activeTimers) clearTimeout(timer);
      fakeCloud.closeAllConnections?.();
      return new Promise((done) => fakeCloud.close(done));
    });

    const revokedEvents = [];
    const agent = new FrpAgent({
      deviceId: "h-r7t35030000001",
      backendUrl: `http://127.0.0.1:${fakeCloud.address().port}`,
      localPort: 9903,
      heartbeatInterval: 60_000,
      presenceWatchWaitSeconds: 0.5,
      presenceWatchRetryMs: 50,
      deviceToken: "synthetic-device-token",
      configDir: dir,
      onRevoked: (info) => revokedEvents.push(info),
    });
    agent.route = {
      hostId: "h-r7t35030000001",
      routeId: "route-h-r7t35030000001",
      routeToken: "abcd2345retry503",
      routeEpoch: 1,
      managedEndpoint: "https://h-abcd2345retry503.tunnel.oysterun.com",
      managedHostname: "h-abcd2345retry503.tunnel.oysterun.com",
      status: "healthy",
      healthy: true,
    };
    agent.connectorCredential = "synthetic-cred-503";
    agent._alive = true;
    agent._startHeartbeat();
    await agent._sendHeartbeat();
    const deadline = Date.now() + 2_000;
    while (waitTimes.length < 4 && Date.now() < deadline) await wait(15);
    assert.ok(waitTimes.length >= 4, `expected 2x 503 + 200 recovery + next wait, got ${waitTimes.length}`);
    const gap1 = waitTimes[1] - waitTimes[0];
    const gap2 = waitTimes[2] - waitTimes[1];
    assert.ok(gap1 >= 35, `first 503 backoff must pause (~50ms), got ${gap1}ms`);
    assert.ok(gap2 >= 75, `second 503 backoff must double (~100ms), got ${gap2}ms`);
    assert.equal(agent._presenceWatchFailures, 0, "valid 200 recovery must reset failure counter");
    assert.equal(revokedEvents.length, 0, "transient 503 must never trigger revocation");
    assert.equal(agent._stopping, false);
    agent.stop();
  }
});

test("R7-B3 T5 (Review Finding #1): Empty, non-object, and malformed 200 /route-presence/.../wait payloads back off with bounded calls, preserve failure count and revision, never revoke, and recover on valid 200", async (t) => {
  const invalidPayloads = [
    { name: "empty body", body: "" },
    { name: "whitespace body", body: "   " },
    { name: "JSON null", body: "null" },
    { name: "JSON array", body: "[]" },
    { name: "JSON primitive string", body: '"ok"' },
    { name: "empty object {}", body: "{}" },
    {
      name: "empty route_status",
      body: JSON.stringify({ route_status: "  ", route_available: true, presence_revision: 9 }),
    },
    {
      name: "non-boolean route_available",
      body: JSON.stringify({ route_status: "healthy", route_available: "true", presence_revision: 9 }),
    },
    {
      name: "negative presence_revision",
      body: JSON.stringify({ route_status: "healthy", route_available: true, presence_revision: -1 }),
    },
    {
      name: "non-integer presence_revision",
      body: JSON.stringify({ route_status: "healthy", route_available: true, presence_revision: 2.5 }),
    },
    {
      name: "string presence_revision",
      body: JSON.stringify({ route_status: "healthy", route_available: true, presence_revision: "2" }),
    },
    {
      name: "missing route_available even with route_status disconnected",
      body: JSON.stringify({ route_status: "disconnected", presence_revision: 9 }),
    },
  ];

  for (const tc of invalidPayloads) {
    const dir = mkdtempSync(join(tmpdir(), "r7-t5-inv200-"));
    t.after(() => rmSync(dir, { recursive: true, force: true }));
    const waitTimes = [];
    let heartbeatCalls = 0;
    let serveValid = false;
    const activeTimers = [];

    const fakeCloud = createHttpServer((req, res) => {
      const u = new URL(req.url, "http://127.0.0.1");
      if (u.pathname === "/api/connectivity/connector/heartbeat" && req.method === "POST") {
        heartbeatCalls += 1;
        res.writeHead(200, { "Content-Type": "application/json" });
        res.end(
          JSON.stringify({
            host_id: "h-r7t5inv2000001",
            route_id: "route-h-r7t5inv2000001",
            route_epoch: 1,
            status: "healthy",
            presence_revision: 4,
            connector_last_seen_at: new Date().toISOString(),
          })
        );
        return;
      }
      if (u.pathname === "/api/connectivity/route-presence/abcd2345inv23456/wait" && req.method === "GET") {
        waitTimes.push(Date.now());
        if (!serveValid) {
          res.writeHead(200, { "Content-Type": "application/json" });
          res.end(tc.body);
          return;
        }
        const timer = setTimeout(() => {
          if (res.writableEnded) return;
          res.writeHead(200, { "Content-Type": "application/json" });
          res.end(
            JSON.stringify({
              route_status: "healthy",
              route_available: true,
              presence_revision: 5,
              changed: true,
              wait_timed_out: false,
            })
          );
        }, 10);
        activeTimers.push(timer);
        req.once("close", () => clearTimeout(timer));
        return;
      }
      res.writeHead(404, { "Content-Type": "application/json" });
      res.end(JSON.stringify({ detail: "not_found" }));
    });
    await new Promise((done) => fakeCloud.listen(0, "127.0.0.1", done));
    t.after(() => {
      for (const timer of activeTimers) clearTimeout(timer);
      fakeCloud.closeAllConnections?.();
      return new Promise((done) => fakeCloud.close(done));
    });

    const revokedEvents = [];
    const agent = new FrpAgent({
      deviceId: "h-r7t5inv2000001",
      backendUrl: `http://127.0.0.1:${fakeCloud.address().port}`,
      localPort: 9905,
      heartbeatInterval: 60_000,
      presenceWatchWaitSeconds: 0.5,
      presenceWatchRetryMs: 45,
      deviceToken: "synthetic-device-token",
      configDir: dir,
      onRevoked: (info) => revokedEvents.push(info),
    });
    agent.route = {
      hostId: "h-r7t5inv2000001",
      routeId: "route-h-r7t5inv2000001",
      routeToken: "abcd2345inv23456",
      routeEpoch: 1,
      managedEndpoint: "https://h-abcd2345inv23456.tunnel.oysterun.com",
      managedHostname: "h-abcd2345inv23456.tunnel.oysterun.com",
      status: "healthy",
      healthy: true,
    };
    agent.connectorCredential = "synthetic-cred-inv200";
    agent._alive = true;
    agent._startHeartbeat();
    await agent._sendHeartbeat();

    // Observe for 170ms with presenceWatchRetryMs=45ms (backoff 45ms -> 90ms -> 180ms):
    // a broken tight loop issues dozens/hundreds of calls; valid backoff allows at most 3 calls.
    await wait(170);
    assert.ok(
      waitTimes.length >= 2 && waitTimes.length <= 3,
      `${tc.name}: expected bounded 2..3 backed-off /wait calls in 170ms, got ${waitTimes.length}`
    );
    assert.ok(
      waitTimes[1] - waitTimes[0] >= 30,
      `${tc.name}: must back off before retrying invalid 200 (gap=${waitTimes[1] - waitTimes[0]}ms)`
    );
    assert.ok(agent._presenceWatchFailures >= 2, `${tc.name}: failure counter must NOT reset on invalid 200`);
    assert.equal(agent._presenceRevision, 4, `${tc.name}: invalid 200 must NOT advance _presenceRevision`);
    assert.equal(heartbeatCalls, 1, `${tc.name}: invalid 200 must NOT trigger spurious heartbeat`);
    assert.equal(revokedEvents.length, 0, `${tc.name}: invalid 200 must NOT trigger revocation`);

    // Now allow valid 200 and verify clean recovery (revision advances to 5 and failures reset to 0).
    serveValid = true;
    const recoverDeadline = Date.now() + 1_000;
    while (agent._presenceRevision !== 5 && Date.now() < recoverDeadline) await wait(15);
    assert.equal(agent._presenceRevision, 5, `${tc.name}: valid 200 must advance revision after backoff`);
    assert.equal(agent._presenceWatchFailures, 0, `${tc.name}: valid 200 must reset failure count`);
    assert.equal(revokedEvents.length, 0);
    agent.stop();
  }
});

test("R7-B3 T6 (Review Finding #2A): Stopping watcher during backoff settles pending delay and coroutine immediately with generation isolation", async (t) => {
  const dir = mkdtempSync(join(tmpdir(), "r7-t6-cancel-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  let waitCalls = 0;
  let serveHealthyAfterGen2 = false;
  const activeTimers = [];

  const fakeCloud = createHttpServer((req, res) => {
    const u = new URL(req.url, "http://127.0.0.1");
    if (u.pathname === "/api/connectivity/connector/heartbeat" && req.method === "POST") {
      res.writeHead(200, { "Content-Type": "application/json" });
      res.end(
        JSON.stringify({
          host_id: "h-r7t6cancel0001",
          route_id: "route-h-r7t6cancel0001",
          route_epoch: 1,
          status: "healthy",
          presence_revision: 1,
          connector_last_seen_at: new Date().toISOString(),
        })
      );
      return;
    }
    if (u.pathname === "/api/connectivity/route-presence/abcd2345cancel23/wait" && req.method === "GET") {
      waitCalls += 1;
      if (!serveHealthyAfterGen2) {
        res.writeHead(503, { "Content-Type": "application/json" });
        res.end(JSON.stringify({ detail: "backoff_now" }));
        return;
      }
      const timer = setTimeout(() => {
        if (res.writableEnded) return;
        res.writeHead(200, { "Content-Type": "application/json" });
        res.end(
          JSON.stringify({
            route_status: "healthy",
            route_available: true,
            presence_revision: 2,
            changed: true,
            wait_timed_out: false,
          })
        );
      }, 20);
      activeTimers.push(timer);
      req.once("close", () => clearTimeout(timer));
      return;
    }
    res.writeHead(404, { "Content-Type": "application/json" });
    res.end(JSON.stringify({ detail: "not_found" }));
  });
  await new Promise((done) => fakeCloud.listen(0, "127.0.0.1", done));
  t.after(() => {
    for (const timer of activeTimers) clearTimeout(timer);
    return new Promise((done) => fakeCloud.close(done));
  });

  const agent = new FrpAgent({
    deviceId: "h-r7t6cancel0001",
    backendUrl: `http://127.0.0.1:${fakeCloud.address().port}`,
    localPort: 9906,
    heartbeatInterval: 60_000,
    presenceWatchWaitSeconds: 0.5,
    presenceWatchRetryMs: 30_000, // Long 30s backoff to prove cancellation settles immediately, never waits 30s!
    deviceToken: "synthetic-device-token",
    configDir: dir,
  });
  agent.route = {
    hostId: "h-r7t6cancel0001",
    routeId: "route-h-r7t6cancel0001",
    routeToken: "abcd2345cancel23",
    routeEpoch: 1,
    managedEndpoint: "https://h-abcd2345cancel23.tunnel.oysterun.com",
    managedHostname: "h-abcd2345cancel23.tunnel.oysterun.com",
    status: "healthy",
    healthy: true,
  };
  agent.connectorCredential = "synthetic-cred-cancel";
  agent._alive = true;
  agent._startHeartbeat();
  await agent._sendHeartbeat();

  // Wait until watcher hits 503 and parks inside _waitPresenceDelay(30_000).
  const parkDeadline = Date.now() + 2_000;
  while (!agent._presenceWatchRetryTimer && Date.now() < parkDeadline) await wait(15);
  assert.ok(agent._presenceWatchRetryTimer, "watcher must be parked in backoff timer");
  const gen1LoopPromise = agent._presenceWatchLoopPromise;
  assert.ok(gen1LoopPromise && typeof gen1LoopPromise.then === "function", "watcher must expose active loop promise");

  // Direct _waitPresenceDelay settlement + generation isolation check:
  // stop generation 1 while sleeping in 30s backoff, and immediately start generation 2.
  serveHealthyAfterGen2 = true;
  const stopAt = Date.now();
  agent._stopPresenceWatch();
  agent._ensurePresenceWatch();
  const gen2LoopPromise = agent._presenceWatchLoopPromise;
  assert.notEqual(gen2LoopPromise, gen1LoopPromise, "new generation must have distinct loop promise");

  // Generation 1 coroutine MUST settle immediately (< 250ms, NOT 30s) and MUST NOT clobber generation 2!
  const settled = await Promise.race([
    gen1LoopPromise.then(() => "settled"),
    wait(300).then(() => "leaked_unsettled"),
  ]);
  assert.equal(settled, "settled", "stopping watcher during backoff must settle suspended loop coroutine immediately");
  assert.ok(Date.now() - stopAt < 300);

  // Generation 2 must remain active and cleanly advance revision to 2.
  const gen2Deadline = Date.now() + 1_000;
  while (agent._presenceRevision !== 2 && Date.now() < gen2Deadline) await wait(15);
  assert.equal(agent._presenceRevision, 2, "generation 2 must stay active and unaffected by generation 1 teardown");
  assert.equal(agent._presenceWatchActive, true, "generation 1 finally must not clear generation 2 active flag");

  // Now verify full agent.stop() also settles a direct _waitPresenceDelay(30_000) immediately with false.
  const delayPromise = agent._waitPresenceDelay(30_000, agent._presenceWatchGeneration);
  agent.stop();
  const delayResult = await Promise.race([
    delayPromise.then((v) => ({ settled: true, value: v })),
    wait(300).then(() => ({ settled: false })),
  ]);
  assert.deepEqual(delayResult, { settled: true, value: false }, "stop() must settle pending _waitPresenceDelay with false");
  const gen2Settled = await Promise.race([
    gen2LoopPromise.then(() => "settled"),
    wait(300).then(() => "leaked_unsettled"),
  ]);
  assert.equal(gen2Settled, "settled", "stop() must settle active loop coroutine cleanly");
  assert.equal(agent._presenceWatchActive, false);
  assert.equal(agent._presenceWatchRetryTimer, null);
});

test("R7-B3 T7 (Review Finding #2B): Transient heartbeat failure (direct & coalesced) after routeUnavailable backs off instead of using cached route.status, handles stale coalesced heartbeat, and recovers cleanly", async (t) => {
  // 7A: Direct transient heartbeat 503 after routeUnavailable must pause via backoff despite cached route.status === "healthy", then recover on 200.
  {
    const dir = mkdtempSync(join(tmpdir(), "r7-t7-hb503-"));
    t.after(() => rmSync(dir, { recursive: true, force: true }));
    let heartbeatCalls = 0;
    const unavailableWaitTimes = [];
    let routeHealthy = true;
    let presenceRev = 1;
    let failNextHeartbeats = 0;
    const activeTimers = [];

    const fakeCloud = createHttpServer((req, res) => {
      const u = new URL(req.url, "http://127.0.0.1");
      if (u.pathname === "/api/connectivity/connector/heartbeat" && req.method === "POST") {
        heartbeatCalls += 1;
        if (failNextHeartbeats > 0) {
          failNextHeartbeats -= 1;
          res.writeHead(503, { "Content-Type": "application/json" });
          res.end(JSON.stringify({ detail: "transient_heartbeat_outage" }));
          return;
        }
        if (!routeHealthy) {
          routeHealthy = true;
          presenceRev += 1;
        }
        res.writeHead(200, { "Content-Type": "application/json" });
        res.end(
          JSON.stringify({
            host_id: "h-r7t7hb50300001",
            route_id: "route-h-r7t7hb50300001",
            route_epoch: 1,
            status: "healthy",
            presence_revision: presenceRev,
            connector_last_seen_at: new Date().toISOString(),
          })
        );
        return;
      }
      if (u.pathname === "/api/connectivity/route-presence/abcd2345hbout234/wait" && req.method === "GET") {
        if (!routeHealthy) {
          unavailableWaitTimes.push(Date.now());
          res.writeHead(200, { "Content-Type": "application/json" });
          res.end(
            JSON.stringify({
              route_status: "disconnected",
              route_available: false,
              presence_revision: presenceRev,
              changed: true,
              wait_timed_out: false,
            })
          );
          return;
        }
        const timer = setTimeout(() => {
          if (res.writableEnded) return;
          res.writeHead(200, { "Content-Type": "application/json" });
          res.end(
            JSON.stringify({
              route_status: "healthy",
              route_available: true,
              presence_revision: presenceRev,
              changed: false,
              wait_timed_out: true,
            })
          );
        }, 500);
        activeTimers.push(timer);
        req.once("close", () => clearTimeout(timer));
        return;
      }
      res.writeHead(404, { "Content-Type": "application/json" });
      res.end(JSON.stringify({ detail: "not_found" }));
    });
    await new Promise((done) => fakeCloud.listen(0, "127.0.0.1", done));
    t.after(() => {
      for (const timer of activeTimers) clearTimeout(timer);
      fakeCloud.closeAllConnections?.();
      return new Promise((done) => fakeCloud.close(done));
    });

    const revokedEvents = [];
    const agent = new FrpAgent({
      deviceId: "h-r7t7hb50300001",
      backendUrl: `http://127.0.0.1:${fakeCloud.address().port}`,
      localPort: 9907,
      heartbeatInterval: 60_000,
      presenceWatchWaitSeconds: 0.5,
      presenceWatchRetryMs: 60,
      deviceToken: "synthetic-device-token",
      configDir: dir,
      onRevoked: (info) => revokedEvents.push(info),
    });
    agent.route = {
      hostId: "h-r7t7hb50300001",
      routeId: "route-h-r7t7hb50300001",
      routeToken: "abcd2345hbout234",
      routeEpoch: 1,
      managedEndpoint: "https://h-abcd2345hbout234.tunnel.oysterun.com",
      managedHostname: "h-abcd2345hbout234.tunnel.oysterun.com",
      status: "healthy",
      healthy: true,
    };
    agent.connectorCredential = "synthetic-cred-hb503";
    agent._alive = true;
    agent._startHeartbeat();
    // Initial heartbeat sets cached agent.route.status === "healthy" and starts watcher.
    await agent._sendHeartbeat();
    assert.equal(agent.route.status, "healthy");

    // Flip to unavailable + 2 transient heartbeat 503 failures, then recovery on 3rd heartbeat.
    routeHealthy = false;
    presenceRev = 2;
    failNextHeartbeats = 2;
    // Wait for initial parked /wait to finish or flip cleanly: restart watch on fresh state via stop/ensure.
    agent._stopPresenceWatch();
    agent._ensurePresenceWatch();

    const recoverDeadline = Date.now() + 2_500;
    while (!routeHealthy && Date.now() < recoverDeadline) await wait(15);
    assert.equal(routeHealthy, true, "heartbeat must eventually recover route to healthy");
    assert.equal(heartbeatCalls, 4, "1 initial + 2 failed 503 + 1 recovered 200 heartbeat");
    assert.equal(unavailableWaitTimes.length, 3, `expected exactly 3 unavailable /wait calls (2 failed + 1 recovered), got ${unavailableWaitTimes.length}`);
    const gap1 = unavailableWaitTimes[1] - unavailableWaitTimes[0];
    const gap2 = unavailableWaitTimes[2] - unavailableWaitTimes[1];
    assert.ok(
      gap1 >= 45,
      `watcher MUST back off after 1st transient heartbeat 503 even though cached route.status stayed healthy (gap=${gap1}ms)`
    );
    assert.ok(
      gap2 >= 90,
      `watcher MUST exponentially back off after 2nd transient heartbeat 503 (gap=${gap2}ms)`
    );
    assert.equal(agent._presenceRevision, 3, "presence revision must advance to 3 after recovery");
    assert.equal(agent._presenceWatchFailures, 0, "successful recovery heartbeat must reset failure counter");
    assert.equal(revokedEvents.length, 0, "transient heartbeat outage must never trigger revocation");
    agent.stop();
  }

  // 7B: Coalesced in-flight heartbeat failing transiently while /wait returns routeUnavailable must also back off (never treat coalesced failure as healthy).
  {
    const dir = mkdtempSync(join(tmpdir(), "r7-t7-coalesce-"));
    t.after(() => rmSync(dir, { recursive: true, force: true }));
    let heartbeatCalls = 0;
    let releaseSlowHeartbeat = null;
    const waitTimes = [];
    let routeHealthy = true;
    let presenceRev = 1;
    const activeTimers = [];

    const fakeCloud = createHttpServer((req, res) => {
      const u = new URL(req.url, "http://127.0.0.1");
      if (u.pathname === "/api/connectivity/connector/heartbeat" && req.method === "POST") {
        heartbeatCalls += 1;
        if (heartbeatCalls === 1) {
          res.writeHead(200, { "Content-Type": "application/json" });
          res.end(
            JSON.stringify({
              host_id: "h-r7t7coal000001",
              route_id: "route-h-r7t7coal000001",
              route_epoch: 1,
              status: "healthy",
              presence_revision: 1,
              connector_last_seen_at: new Date().toISOString(),
            })
          );
          return;
        }
        if (heartbeatCalls === 2) {
          // Slow in-flight heartbeat that fails with 503 while watcher coalesces onto it!
          releaseSlowHeartbeat = () => {
            if (res.writableEnded) return;
            res.writeHead(503, { "Content-Type": "application/json" });
            res.end(JSON.stringify({ detail: "coalesced_transient_503" }));
          };
          return;
        }
        routeHealthy = true;
        presenceRev = 3;
        res.writeHead(200, { "Content-Type": "application/json" });
        res.end(
          JSON.stringify({
            host_id: "h-r7t7coal000001",
            route_id: "route-h-r7t7coal000001",
            route_epoch: 1,
            status: "healthy",
            presence_revision: presenceRev,
            connector_last_seen_at: new Date().toISOString(),
          })
        );
        return;
      }
      if (u.pathname === "/api/connectivity/route-presence/abcd2345coal2345/wait" && req.method === "GET") {
        waitTimes.push(Date.now());
        if (!routeHealthy) {
          res.writeHead(200, { "Content-Type": "application/json" });
          res.end(
            JSON.stringify({
              route_status: "disconnected",
              route_available: false,
              presence_revision: presenceRev,
              changed: true,
              wait_timed_out: false,
            })
          );
          return;
        }
        const timer = setTimeout(() => {
          if (res.writableEnded) return;
          res.writeHead(200, { "Content-Type": "application/json" });
          res.end(
            JSON.stringify({
              route_status: "healthy",
              route_available: true,
              presence_revision: presenceRev,
              changed: false,
              wait_timed_out: true,
            })
          );
        }, 500);
        activeTimers.push(timer);
        req.once("close", () => clearTimeout(timer));
        return;
      }
      res.writeHead(404, { "Content-Type": "application/json" });
      res.end(JSON.stringify({ detail: "not_found" }));
    });
    await new Promise((done) => fakeCloud.listen(0, "127.0.0.1", done));
    t.after(() => {
      for (const timer of activeTimers) clearTimeout(timer);
      fakeCloud.closeAllConnections?.();
      return new Promise((done) => fakeCloud.close(done));
    });

    const agent = new FrpAgent({
      deviceId: "h-r7t7coal000001",
      backendUrl: `http://127.0.0.1:${fakeCloud.address().port}`,
      localPort: 9907,
      heartbeatInterval: 60_000,
      presenceWatchWaitSeconds: 0.5,
      presenceWatchRetryMs: 70,
      deviceToken: "synthetic-device-token",
      configDir: dir,
    });
    agent.route = {
      hostId: "h-r7t7coal000001",
      routeId: "route-h-r7t7coal000001",
      routeToken: "abcd2345coal2345",
      routeEpoch: 1,
      managedEndpoint: "https://h-abcd2345coal2345.tunnel.oysterun.com",
      managedHostname: "h-abcd2345coal2345.tunnel.oysterun.com",
      status: "healthy",
      healthy: true,
    };
    agent.connectorCredential = "synthetic-cred-coal";
    agent._alive = true;
    agent._startHeartbeat();
    await agent._sendHeartbeat();

    // Start a slow heartbeat (heartbeat #2) in flight BEFORE triggering unavailable /wait.
    const slowHbPromise = agent._sendHeartbeat();
    const waitSlow = Date.now() + 1_000;
    while (!releaseSlowHeartbeat && Date.now() < waitSlow) await wait(10);
    assert.ok(releaseSlowHeartbeat, "slow heartbeat #2 must be in flight");

    routeHealthy = false;
    presenceRev = 2;
    agent._stopPresenceWatch();
    const waitCountBeforeFlip = waitTimes.length;
    agent._ensurePresenceWatch();

    // Wait for watcher to receive unavailable /wait and coalesce onto heartbeat #2.
    const waitCoal = Date.now() + 1_000;
    while (waitTimes.length <= waitCountBeforeFlip && Date.now() < waitCoal) await wait(10);
    await wait(25);
    assert.equal(heartbeatCalls, 2, "watcher must coalesce onto the in-flight heartbeat #2");

    // Now fail heartbeat #2 with 503 and measure backoff before watcher sends next /wait!
    const failedAt = Date.now();
    releaseSlowHeartbeat();
    await slowHbPromise;

    const recoverDeadline = Date.now() + 2_000;
    while (!routeHealthy && Date.now() < recoverDeadline) await wait(15);
    assert.equal(routeHealthy, true, "watcher must recover cleanly after coalesced 503 backoff");
    assert.equal(heartbeatCalls, 3);
    const nextWaitAfterCoalescedFailure = waitTimes[waitCountBeforeFlip + 1];
    assert.ok(
      nextWaitAfterCoalescedFailure - failedAt >= 50,
      `coalesced heartbeat 503 must trigger backoff (>= 50ms), got ${nextWaitAfterCoalescedFailure - failedAt}ms`
    );
    assert.equal(agent._presenceRevision, 3);
    agent.stop();
  }

  // 7C: Coalesced stale pre-event healthy heartbeat (presence_revision < signalRevision) must NOT
  // regress _presenceRevision or swallow revocation; watcher issues a fresh authoritative heartbeat.
  {
    const dir = mkdtempSync(join(tmpdir(), "r7-t7-stale-coal-"));
    t.after(() => rmSync(dir, { recursive: true, force: true }));
    let heartbeatCalls = 0;
    let releaseStaleHealthyHeartbeat = null;
    let routeHealthy = true;
    let presenceRev = 1;
    const activeTimers = [];

    const fakeCloud = createHttpServer((req, res) => {
      const u = new URL(req.url, "http://127.0.0.1");
      if (u.pathname === "/api/connectivity/connector/heartbeat" && req.method === "POST") {
        heartbeatCalls += 1;
        if (heartbeatCalls === 1) {
          res.writeHead(200, { "Content-Type": "application/json" });
          res.end(
            JSON.stringify({
              host_id: "h-r7t7stalecoal1",
              route_id: "route-h-r7t7stalecoal1",
              route_epoch: 1,
              status: "healthy",
              presence_revision: 1,
              connector_last_seen_at: new Date().toISOString(),
            })
          );
          return;
        }
        if (heartbeatCalls === 2) {
          // Started before revocation: responds 200 with stale presence_revision=1!
          releaseStaleHealthyHeartbeat = () => {
            if (res.writableEnded) return;
            res.writeHead(200, { "Content-Type": "application/json" });
            res.end(
              JSON.stringify({
                host_id: "h-r7t7stalecoal1",
                route_id: "route-h-r7t7stalecoal1",
                route_epoch: 1,
                status: "healthy",
                presence_revision: 1,
                connector_last_seen_at: new Date().toISOString(),
              })
            );
          };
          return;
        }
        // Heartbeat #3 reflects the actual revocation!
        res.writeHead(403, { "Content-Type": "application/json", "X-Oysterun-Error-Code": "http_403" });
        res.end(JSON.stringify({ detail: "connectivity_credential_revoked" }));
        return;
      }
      if (u.pathname === "/api/connectivity/host/route" && req.method === "POST") {
        res.writeHead(403, { "Content-Type": "application/json", "X-Oysterun-Error-Code": "account_suspended" });
        res.end(JSON.stringify({ detail: "account_suspended" }));
        return;
      }
      if (u.pathname === "/api/connectivity/route-presence/abcd2345stalec23/wait" && req.method === "GET") {
        if (!routeHealthy) {
          res.writeHead(200, { "Content-Type": "application/json" });
          res.end(
            JSON.stringify({
              route_status: "disconnected",
              route_available: false,
              presence_revision: presenceRev,
              changed: true,
              wait_timed_out: false,
            })
          );
          return;
        }
        const timer = setTimeout(() => {
          if (res.writableEnded) return;
          res.writeHead(200, { "Content-Type": "application/json" });
          res.end(
            JSON.stringify({
              route_status: "healthy",
              route_available: true,
              presence_revision: presenceRev,
              changed: false,
              wait_timed_out: true,
            })
          );
        }, 500);
        activeTimers.push(timer);
        req.once("close", () => clearTimeout(timer));
        return;
      }
      res.writeHead(404, { "Content-Type": "application/json" });
      res.end(JSON.stringify({ detail: "not_found" }));
    });
    await new Promise((done) => fakeCloud.listen(0, "127.0.0.1", done));
    t.after(() => {
      for (const timer of activeTimers) clearTimeout(timer);
      fakeCloud.closeAllConnections?.();
      return new Promise((done) => fakeCloud.close(done));
    });

    const revokedEvents = [];
    const agent = new FrpAgent({
      deviceId: "h-r7t7stalecoal1",
      backendUrl: `http://127.0.0.1:${fakeCloud.address().port}`,
      localPort: 9907,
      heartbeatInterval: 60_000,
      presenceWatchWaitSeconds: 0.5,
      presenceWatchRetryMs: 50,
      deviceToken: "synthetic-device-token",
      configDir: dir,
      onRevoked: (info) => revokedEvents.push(info),
    });
    agent.route = {
      hostId: "h-r7t7stalecoal1",
      routeId: "route-h-r7t7stalecoal1",
      routeToken: "abcd2345stalec23",
      routeEpoch: 1,
      managedEndpoint: "https://h-abcd2345stalec23.tunnel.oysterun.com",
      managedHostname: "h-abcd2345stalec23.tunnel.oysterun.com",
      status: "healthy",
      healthy: true,
    };
    agent.connectorCredential = "synthetic-cred-stalecoal";
    agent._alive = true;
    agent._startHeartbeat();
    await agent._sendHeartbeat();

    // Start slow pre-event heartbeat #2 before revocation flips presenceRev -> 2.
    const staleHbPromise = agent._sendHeartbeat();
    const waitSlow = Date.now() + 1_000;
    while (!releaseStaleHealthyHeartbeat && Date.now() < waitSlow) await wait(10);
    assert.ok(releaseStaleHealthyHeartbeat);

    routeHealthy = false;
    presenceRev = 2;
    agent._stopPresenceWatch();
    agent._ensurePresenceWatch();
    await wait(30);
    assert.equal(heartbeatCalls, 2, "watcher coalesces onto in-flight pre-event heartbeat #2");

    // Release stale healthy response (presence_revision=1 < signalRevision=2):
    // watcher must NOT regress _presenceRevision and must immediately send fresh heartbeat #3 -> revoked!
    releaseStaleHealthyHeartbeat();
    await staleHbPromise;
    const revokeDeadline = Date.now() + 1_500;
    while (revokedEvents.length === 0 && Date.now() < revokeDeadline) await wait(15);
    assert.equal(revokedEvents.length, 1, "stale coalesced heartbeat must not hide revocation");
    assert.equal(revokedEvents[0].code, "account_suspended");
    assert.equal(agent._presenceRevision, 2, "stale heartbeat must never regress _presenceRevision below 2");
    assert.equal(heartbeatCalls, 3);
    assert.equal(agent._stopping, true);
  }
});

test("R7-B2/B3 T4: Live isolated Host (server.mjs) with 60s heartbeat tears down within 15s on E5 account_suspended, E4 host_abuse, and E6/E7 unbind, preserves local work/password, clears stale binding only on unbind, and supports zero-restart recovery", async () => {
  const tempHome = mkdtempSync(join(tmpdir(), "r7-live-host-"));
  const configDir = join(tempHome, ".oysterun");
  const browseRoot = join(tempHome, "browse");
  const logPath = join(tempHome, "host.log");
  const fakeFrpcPath = join(tempHome, "fake-frpc.sh");
  const DASH_PASS = "synthetic-r7-dash-pass";
  mkdirSync(configDir, { recursive: true });
  mkdirSync(join(browseRoot, "local-demo", ".oysterun", "site"), { recursive: true });
  writeFileSync(
    join(browseRoot, "local-demo", ".oysterun", "site", "index.html"),
    "<!doctype html><h1>Synthetic Local Demo Site</h1>"
  );
  writeFileSync(
    join(browseRoot, "local-demo", ".oysterun", "config.json"),
    JSON.stringify({ web: { enabled: true, root: ".oysterun/site", access: "owner_only" } })
  );

  writeFileSync(
    fakeFrpcPath,
    `#!/bin/sh
if [ "$1" = "--version" ]; then echo "${FRP_VERSION}"; exit 0; fi
if [ "$1" = "verify" ]; then echo "ok"; exit 0; fi
echo "login to server success"
echo "[bootstrap] start proxy success"
trap 'exit 0' TERM INT
while true; do sleep 1; done
`,
    { encoding: "utf8", mode: 0o755 }
  );
  chmodSync(fakeFrpcPath, 0o755);

  // Controllable synthetic Cloud state.
  let cloudMode = "healthy"; // "healthy" | "e5_account_suspended" | "e4_host_abuse" | "e6_unbound"
  let presenceRev = 1;
  let routeEpoch = 1;
  let credSeq = 0;
  let activeCred = null;
  let cloudCalls = { heartbeat: 0, route: 0, cred: 0, wait: 0 };
  const activeWaiters = new Set();

  const wakeWaiters = () => {
    for (const w of [...activeWaiters]) w.wake();
  };

  const fakeCloud = createHttpServer((req, res) => {
    const u = new URL(req.url, "http://127.0.0.1");
    if (u.pathname === "/api/connectivity/host/route" && req.method === "POST") {
      cloudCalls.route += 1;
      if (cloudMode === "e5_account_suspended") {
        res.writeHead(403, { "Content-Type": "application/json", "X-Oysterun-Error-Code": "account_suspended" });
        res.end(JSON.stringify({ detail: "account_suspended" }));
        return;
      }
      if (cloudMode === "e6_unbound") {
        res.writeHead(403, {
          "Content-Type": "application/json",
          "X-Oysterun-Error-Code": "account_required_for_managed_tunnel",
        });
        res.end(JSON.stringify({ detail: "account_required_for_managed_tunnel" }));
        return;
      }
      // Healthy OR E4 host_abuse (POST /host/route passes check_host_suspension=False on real Cloud!).
      res.writeHead(200, { "Content-Type": "application/json" });
      res.end(
        JSON.stringify({
          ...makeFakeRoute({ hostId: "h-r7livehost0001", routeToken: "abcd2345rlive234", routeEpoch }),
          status: cloudMode === "healthy" ? "healthy" : "disconnected",
          healthy: cloudMode === "healthy",
        })
      );
      return;
    }
    if (u.pathname === "/api/connectivity/host/connector-credential" && req.method === "POST") {
      cloudCalls.cred += 1;
      if (cloudMode === "e4_host_abuse") {
        res.writeHead(403, { "Content-Type": "application/json", "X-Oysterun-Error-Code": "http_403" });
        res.end(JSON.stringify({ detail: "connectivity_route_suspended" }));
        return;
      }
      if (cloudMode === "e5_account_suspended") {
        res.writeHead(403, { "Content-Type": "application/json", "X-Oysterun-Error-Code": "account_suspended" });
        res.end(JSON.stringify({ detail: "account_suspended" }));
        return;
      }
      if (cloudMode === "e6_unbound") {
        res.writeHead(403, {
          "Content-Type": "application/json",
          "X-Oysterun-Error-Code": "account_required_for_managed_tunnel",
        });
        res.end(JSON.stringify({ detail: "account_required_for_managed_tunnel" }));
        return;
      }
      credSeq += 1;
      const cred = makeFakeCredential({
        hostId: "h-r7livehost0001",
        routeId: "route-h-r7livehost0001",
        routeEpoch,
        seq: credSeq,
      });
      activeCred = cred.credential;
      res.writeHead(200, { "Content-Type": "application/json" });
      res.end(JSON.stringify(cred));
      return;
    }
    if (u.pathname === "/api/connectivity/connector/heartbeat" && req.method === "POST") {
      cloudCalls.heartbeat += 1;
      const auth = String(req.headers.authorization || "");
      if (cloudMode !== "healthy" || auth !== `Bearer ${activeCred}`) {
        res.writeHead(403, { "Content-Type": "application/json", "X-Oysterun-Error-Code": "http_403" });
        res.end(JSON.stringify({ detail: "connectivity_credential_revoked" }));
        return;
      }
      res.writeHead(200, { "Content-Type": "application/json" });
      res.end(
        JSON.stringify({
          host_id: "h-r7livehost0001",
          route_id: "route-h-r7livehost0001",
          route_epoch: routeEpoch,
          status: "healthy",
          presence_revision: presenceRev,
          connector_last_seen_at: new Date().toISOString(),
        })
      );
      return;
    }
    if (u.pathname === "/api/connectivity/route-presence/abcd2345rlive234/wait" && req.method === "GET") {
      cloudCalls.wait += 1;
      const afterRev = Number(u.searchParams.get("after_revision"));
      const waitSec = Number(u.searchParams.get("wait_seconds"));
      const buildResp = (timedOut) => ({
        route_status: cloudMode === "healthy" ? "healthy" : "disconnected",
        route_available: cloudMode === "healthy",
        presence_revision: presenceRev,
        changed: presenceRev !== afterRev,
        wait_timed_out: timedOut && presenceRev === afterRev,
      });
      if (presenceRev !== afterRev) {
        res.writeHead(200, { "Content-Type": "application/json" });
        res.end(JSON.stringify(buildResp(false)));
        return;
      }
      const entry = {
        wake: () => {
          if (res.writableEnded) return;
          clearTimeout(entry.timer);
          activeWaiters.delete(entry);
          res.writeHead(200, { "Content-Type": "application/json" });
          res.end(JSON.stringify(buildResp(false)));
        },
        timer: null,
      };
      entry.timer = setTimeout(() => {
        activeWaiters.delete(entry);
        if (res.writableEnded) return;
        res.writeHead(200, { "Content-Type": "application/json" });
        res.end(JSON.stringify(buildResp(true)));
      }, Math.round(waitSec * 1000));
      req.once("close", () => {
        clearTimeout(entry.timer);
        activeWaiters.delete(entry);
      });
      activeWaiters.add(entry);
      return;
    }
    if (u.pathname === "/v1/account/host-binding" && req.method === "GET") {
      res.writeHead(200, { "Content-Type": "application/json" });
      if (cloudMode === "e6_unbound") {
        res.end(
          JSON.stringify({
            bound: false,
            host_id: "h-r7livehost0001",
            remote_eligible: false,
            remote_ineligible_reason: "account_required_for_managed_tunnel",
          })
        );
        return;
      }
      res.end(
        JSON.stringify({
          bound: true,
          host_id: "h-r7livehost0001",
          bound_provider: "apple",
          bound_email_display: "r7-owner@example.test",
          bound_user_id: "usr-r7-owner",
          claimed_at: "2026-12-22T00:00:00Z",
          owner_changed_on_rebind: false,
          remote_eligible: cloudMode === "healthy",
          remote_ineligible_reason:
            cloudMode === "e5_account_suspended"
              ? "account_suspended"
              : cloudMode === "e4_host_abuse"
                ? "host_abuse_suspended"
                : null,
        })
      );
      return;
    }
    res.writeHead(200, { "Content-Type": "application/json" });
    res.end(JSON.stringify({ ok: true }));
  });
  await new Promise((done) => fakeCloud.listen(0, "127.0.0.1", done));
  const cloudUrl = `http://127.0.0.1:${fakeCloud.address().port}`;
  const port = await reserveFreePort();
  const sitePort = await reserveFreePort();
  const dash = `http://127.0.0.1:${port}`;
  const sites = `http://127.0.0.1:${sitePort}`;

  let child = null;
  try {
    const accountToken1 = "synthetic-r7-account-token-1";
    withIsolatedConfigDir(configDir, () => {
      writeConfig({
        port,
        site_port: sitePort,
        dashboard_user: "admin",
        dashboard_password_hash: hashDashboardPassword(DASH_PASS),
        default_browse_path: browseRoot,
        managed_tunnel_enabled: true,
        tunnel_provider: "frp",
        backend_url: cloudUrl,
      });
      writeCloudIdentity({
        backend_url: cloudUrl,
        host_id: "h-r7livehost0001",
        device_id: "h-r7livehost0001",
        device_token: "synthetic-r7-device-token",
        host_credential: "synthetic-r7-device-token",
        bound: true,
        bound_provider: "apple",
        bound_email_display: "r7-owner@example.test",
        bound_user_id: "usr-r7-owner",
        claimed_at: "2026-12-22T00:00:00Z",
      });
      const seededSessions = new DashboardSessionStore({ configDir });
      seededSessions.set(accountToken1, { issuedAtMs: Date.now(), username: "admin", source: "account" });
    });

    // Spawn with DEFAULT 60s heartbeat interval (explicitly NOT accelerated!) to prove R7-B3!
    child = spawnIsolatedHost({
      tempHome,
      configDir,
      browseRoot,
      port,
      sitePort,
      backendUrl: cloudUrl,
      logPath,
      extraEnv: {
        OYSTERUN_FRPC_PATH: fakeFrpcPath,
        OYSTERUN_HEARTBEAT_INTERVAL: "60000",
      },
    });
    await waitForHostReady(dash, sites, child, logPath);
    const initialPid = child.pid;

    const waitRemoteReady = async (expectedReady, timeoutMs = 12_000) => {
      const deadline = Date.now() + timeoutMs;
      while (Date.now() < deadline) {
        const h = await (await fetch(`${dash}/health`)).json();
        if (h.remote_ready === expectedReady) return h;
        await wait(100);
      }
      throw new Error(
        `Timed out waiting for remote_ready=${expectedReady}. Log:\n${readFileSync(logPath, "utf8")}`
      );
    };

    // Wait for initial Remote Ready + parked /route-presence/.../wait.
    await waitRemoteReady(true, 15_000);
    const parkDeadline = Date.now() + 5_000;
    while (activeWaiters.size === 0 && Date.now() < parkDeadline) await wait(50);
    assert.equal(activeWaiters.size, 1, "live Host FrpAgent must park /route-presence/.../wait after initial heartbeat");

    // Local password login + verify account session works before revocation.
    const localLoginRes = await fetch(`${dash}/auth/login`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ username: "admin", password: DASH_PASS }),
    });
    assert.equal(localLoginRes.status, 200);
    const { token: localPassToken } = await localLoginRes.json();
    const localPassCookie = String(localLoginRes.headers.get("set-cookie") || "").split(";")[0];
    assert.equal(
      (await fetch(`${dash}/sessions`, { headers: { Authorization: `Bearer ${accountToken1}` } })).status,
      200
    );

    // Verify local website preview works via owner handoff before revocation.
    const checkLocalSitePreview = async () => {
      const s1 = await fetch(`${sites}/sites/local-demo/`, { redirect: "manual" });
      assert.equal(s1.status, 302);
      const s2 = await fetch(s1.headers.get("location"), { redirect: "manual", headers: { Cookie: localPassCookie } });
      assert.equal(s2.status, 302);
      const s3 = await fetch(s2.headers.get("location"), { redirect: "manual" });
      assert.equal(s3.status, 302);
      const siteCookie = String(s3.headers.get("set-cookie") || "").split(";")[0];
      const s4 = await fetch(`${sites}/sites/local-demo/`, { headers: { Cookie: siteCookie } });
      assert.equal(s4.status, 200);
      assert.match(await s4.text(), /Synthetic Local Demo Site/);
    };
    await checkLocalSitePreview();

    // ── SCENARIO A: E5 account_suspended (out-of-process CLI: NO early wakeWaiters()!) ──
    const tE5 = Date.now();
    cloudMode = "e5_account_suspended";
    routeEpoch += 1;
    presenceRev += 1;
    activeCred = null;
    // Note: intentionally NOT calling wakeWaiters() here! Real abuse_suspension.py runs out-of-process,
    // so detection must still complete within the 15s bound (at wait_seconds <= 8-10s)!
    const e5Health = await waitRemoteReady(false, 13_000);
    const e5ElapsedMs = Date.now() - tE5;
    assert.ok(e5ElapsedMs < 13_000, `E5 CLI revocation must complete well inside 15s bound (got ${e5ElapsedMs}ms)`);
    assert.equal(e5Health.remote_state, "local_only");
    assert.equal(child.pid, initialPid, "E5 teardown must keep same Host PID");
    assert.equal(withIsolatedConfigDir(configDir, () => readConfig().managed_tunnel_enabled), false);
    assert.equal(
      withIsolatedConfigDir(configDir, () => readAccountBindingSummary().bound),
      true,
      "E5 account suspension must preserve bound summary (Host stays bound to suspended account)"
    );
    assert.equal(
      (await fetch(`${dash}/sessions`, { headers: { Authorization: `Bearer ${accountToken1}` } })).status,
      401,
      "E5 must invalidate account-derived dashboard session (401)"
    );
    assert.equal(
      (await fetch(`${dash}/sessions`, { headers: { Authorization: `Bearer ${localPassToken}` } })).status,
      200,
      "E5 must preserve local password session (200)"
    );
    await checkLocalSitePreview();
    // Prove zero reconnect loop after E5 teardown.
    const callsAfterE5 = { ...cloudCalls };
    await wait(500);
    assert.deepEqual(cloudCalls, callsAfterE5, "zero Cloud reconnect/heartbeat/wait calls after E5 teardown");

    // ── ZERO-RESTART RECOVERY AFTER E5 LIFT ──
    cloudMode = "healthy";
    presenceRev += 1;
    const recoverRes = await fetch(`${dash}/dev/preferences/account/bind-complete`, {
      method: "POST",
      headers: { Authorization: `Bearer ${localPassToken}`, "Content-Type": "application/json" },
      body: "{}",
    });
    assert.equal(recoverRes.status, 200);
    await waitRemoteReady(true, 10_000);
    assert.equal(child.pid, initialPid, "recovery after E5 lift must stay zero-restart on same PID");
    const parkAfterE5 = Date.now() + 5_000;
    while (activeWaiters.size === 0 && Date.now() < parkAfterE5) await wait(50);
    assert.equal(activeWaiters.size, 1);

    // ── SCENARIO B: E4 host_abuse (POST /host/route 200 -> POST /connector-credential 403 connectivity_route_suspended) ──
    const tE4 = Date.now();
    cloudMode = "e4_host_abuse";
    routeEpoch += 1;
    presenceRev += 1;
    activeCred = null;
    // Out-of-process CLI again (no wakeWaiters()): must still complete within 15s!
    const e4Health = await waitRemoteReady(false, 13_000);
    const e4ElapsedMs = Date.now() - tE4;
    assert.ok(e4ElapsedMs < 13_000, `E4 CLI revocation must complete well inside 15s bound (got ${e4ElapsedMs}ms)`);
    assert.equal(e4Health.remote_state, "local_only");
    assert.equal(withIsolatedConfigDir(configDir, () => readAccountBindingSummary().bound), true);
    assert.equal(
      (await fetch(`${dash}/sessions`, { headers: { Authorization: `Bearer ${localPassToken}` } })).status,
      200
    );
    const callsAfterE4 = { ...cloudCalls };
    await wait(500);
    assert.deepEqual(cloudCalls, callsAfterE4, "zero Cloud reconnect/heartbeat/wait calls after E4 teardown");

    // ── ZERO-RESTART RECOVERY AFTER E4 LIFT, THEN SCENARIO C: E6/E7 UNBIND (in-process wake!) ──
    cloudMode = "healthy";
    presenceRev += 1;
    const recover2Res = await fetch(`${dash}/dev/preferences/account/bind-complete`, {
      method: "POST",
      headers: { Authorization: `Bearer ${localPassToken}`, "Content-Type": "application/json" },
      body: "{}",
    });
    assert.equal(recover2Res.status, 200);
    await waitRemoteReady(true, 10_000);
    const parkAfterE4 = Date.now() + 5_000;
    while (activeWaiters.size === 0 && Date.now() < parkAfterE4) await wait(50);
    assert.equal(activeWaiters.size, 1);

    const tE6 = Date.now();
    cloudMode = "e6_unbound";
    routeEpoch += 1;
    presenceRev += 1;
    activeCred = null;
    wakeWaiters(); // In-process Cloud API unbind/deletion wakes /wait immediately!
    const e6Health = await waitRemoteReady(false, 5_000);
    const e6ElapsedMs = Date.now() - tE6;
    assert.ok(e6ElapsedMs < 3_000, `E6/E7 in-process revocation must complete in < 3s (got ${e6ElapsedMs}ms)`);
    assert.equal(e6Health.remote_state, "local_only");
    assert.equal(child.pid, initialPid, "E6 teardown must keep same Host PID");
    const clearedSummary = withIsolatedConfigDir(configDir, () => readAccountBindingSummary());
    assert.equal(clearedSummary.bound, false, "E6/E7 unbind/deletion must clear stale cached binding summary");
    assert.equal(clearedSummary.bound_user_id, null, "E6/E7 must clear bound_user_id");
    assert.equal(
      (await fetch(`${dash}/sessions`, { headers: { Authorization: `Bearer ${localPassToken}` } })).status,
      200,
      "E6/E7 must preserve local password session"
    );
    await checkLocalSitePreview();
    const callsAfterE6 = { ...cloudCalls };
    await wait(500);
    assert.deepEqual(cloudCalls, callsAfterE6, "zero Cloud reconnect/heartbeat/wait calls after E6 teardown");
  } finally {
    for (const w of activeWaiters) clearTimeout(w.timer);
    await stopIsolatedHost(child);
    await new Promise((done) => fakeCloud.close(done));
    rmSync(tempHome, { recursive: true, force: true });
  }
});
