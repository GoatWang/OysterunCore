#!/usr/bin/env node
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
  renameSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { createServer as createHttpServer } from "node:http";
import { createServer as createNetServer } from "node:net";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { WebSocket as WsClient } from "ws";

import {
  readAccountBindingSummary,
  readCloudIdentity,
  readConfig,
  writeCloudIdentity,
  writeConfig,
} from "./config.mjs";
import { hashDashboardPassword } from "./dashboard-password.mjs";
import { DashboardSessionStore } from "./dashboard-session-store.mjs";
import {
  APP_ACCOUNT_BIND_RETURN_URL,
  buildHostAccountReturnUrl,
  extractCloudErrorCode,
  isRemoteRevocationErrorCode,
  isWebsiteSharingBlockedByOwnerEpoch,
  pollHostBindCodeStatus,
  readAccountOwnerEpoch,
  refreshHostAccountBinding,
  REMOTE_REVOCATION_ERROR_CODES,
  startHostAccountBinding,
  syncHostAccountBindingDetailed,
} from "./host-account-binding.mjs";
import { runCliAccountBind } from "./cli-account-bind.mjs";
import {
  LOCAL_SERVICE_CONTROL_HEADER,
  readLocalServiceControlToken,
} from "./service-control-token.mjs";
import { FrpAgent, FRP_VERSION } from "./frp-agent.mjs";
import { deriveManagedTunnelRuntimeStatus } from "./connectivity/managed-tunnel-runtime-status.mjs";
import { ManagedWebRtcSignalingService } from "./connectivity/webrtc-signaling-service.mjs";

const __dirname = dirname(fileURLToPath(import.meta.url));

function makeTempConfigPath(prefix = "oysterun-p849-") {
  const dir = mkdtempSync(join(tmpdir(), prefix));
  return { dir, configPath: join(dir, "config.json") };
}

function seedIsolatedCloudIdentity({ hostId = "h-p849test00000001", deviceToken = "dev-secret-token-should-never-appear-in-qr" } = {}) {
  writeConfig({
    display_name: "Studio Mac",
    cloud_backend_url: "https://api.oysterun.com",
    cloud_backend_stage: "prod",
  });
  writeCloudIdentity({
    device_id: hostId,
    host_id: hostId,
    device_token: deviceToken,
    host_credential: deviceToken,
    backend_url: "https://api.oysterun.com",
    backend_stage: "prod",
    bound: false,
    bound_provider: null,
    bound_email_display: null,
    bound_user_id: null,
    claimed_at: null,
  });
}

test("P849 T1: startHostAccountBinding({ qrOnly: true }) emits clean 10-min single-use Binding QR with zero Tunnel URL/password/secret", async () => {
  seedIsolatedCloudIdentity();

  const calls = [];
  const expiresAt = new Date(Date.now() + 600_000).toISOString();
  const mockFetch = async (url, init = {}) => {
    calls.push({ url: String(url), method: init.method, headers: init.headers, body: JSON.parse(init.body || "{}") });
    return new Response(
      JSON.stringify({
        bind_code: "bind-code-abc123",
        host_id: "h-p849test00000001",
        host_display_name: "Studio Mac",
        expires_at: expiresAt,
        expires_in_seconds: 600,
        login_url: "https://api.oysterun.com/account/login?bind_code=bind-code-abc123",
        qr_payload: {
          type: "oysterun_account_bind",
          version: 1,
          bind_code: "bind-code-abc123",
          host_id: "h-p849test00000001",
          host_display_name: "Studio Mac",
          expires_at: expiresAt,
        },
      }),
      { status: 200, headers: { "Content-Type": "application/json" } }
    );
  };

  const result = await startHostAccountBinding({
    qrOnly: true,
    fetchFn: mockFetch,
  });

  assert.equal(calls.length, 1);
  assert.equal(calls[0].url, "https://api.oysterun.com/v1/account/bind-code");
  assert.equal(calls[0].headers.Authorization, "Bearer dev-secret-token-should-never-appear-in-qr");
  assert.equal(result.bind_code, "bind-code-abc123");
  assert.equal(result.host_id, "h-p849test00000001");
  assert.equal(result.host_display_name, "Studio Mac");
  assert.equal(result.qr_payload.type, "oysterun_account_bind");
  assert.equal(result.qr_payload.version, 1);
  assert.equal(result.qr_payload.bind_code, "bind-code-abc123");

  const serializedQr = JSON.stringify(result.qr_payload);
  assert.doesNotMatch(serializedQr, /tunnel\.oysterun\.com/i, "Binding QR must contain ZERO Tunnel URL");
  assert.doesNotMatch(serializedQr, /dev-secret-token/i, "Binding QR must contain ZERO device_token secret");
  assert.doesNotMatch(serializedQr, /password/i, "Binding QR must contain ZERO password");
});

test("P849 T2: pollHostBindCodeStatus persists bound summary and surfaces owner_changed_on_rebind", async () => {
  seedIsolatedCloudIdentity({ hostId: "h-1", deviceToken: "dev-tok" });

  const statuses = [
    { status: "pending", host_id: "h-1", bound: false, expires_at: new Date(Date.now() + 60_000).toISOString() },
    {
      status: "bound",
      host_id: "h-1",
      bound: true,
      bound_provider: "apple",
      bound_email_display: "alice@example.com",
      bound_user_id: "usr-alice",
      claimed_at: "2026-12-19T10:00:00Z",
      owner_changed_on_rebind: true,
    },
  ];
  let idx = 0;
  const mockFetch = async (url) => {
    assert.match(String(url), /\/v1\/account\/bind-code\/status\?bind_code=code-xyz/);
    const payload = statuses[idx++];
    return new Response(JSON.stringify(payload), {
      status: 200,
      headers: { "Content-Type": "application/json" },
    });
  };

  const first = await pollHostBindCodeStatus({
    bindCode: "code-xyz",
    fetchFn: mockFetch,
  });
  assert.equal(first.status, "pending");
  assert.equal(readAccountBindingSummary().bound, false);

  const second = await pollHostBindCodeStatus({
    bindCode: "code-xyz",
    fetchFn: mockFetch,
  });
  assert.equal(second.status, "bound");
  assert.equal(second.owner_changed_on_rebind, true);
  const persisted = readAccountBindingSummary();
  assert.equal(persisted.bound, true);
  assert.equal(persisted.bound_provider, "apple");
  assert.equal(persisted.bound_email_display, "alice@example.com");
  assert.equal(persisted.bound_user_id, "usr-alice");
});

test("P849 T3: syncHostAccountBindingDetailed & refreshHostAccountBinding detect unbind, owner change, and remote_eligible=false", async () => {
  seedIsolatedCloudIdentity({ hostId: "h-sync", deviceToken: "dev-tok" });

  // Step 1: bind to Alice
  let nextPayload = {
    bound: true,
    host_id: "h-sync",
    bound_provider: "google",
    bound_email_display: "alice@example.com",
    bound_user_id: "usr-alice",
    claimed_at: "2026-12-19T10:00:00Z",
    owner_changed_on_rebind: false,
    remote_eligible: true,
    remote_ineligible_reason: null,
    remote_revoked_at: null,
  };
  const mockFetch = async () =>
    new Response(JSON.stringify(nextPayload), {
      status: 200,
      headers: { "Content-Type": "application/json" },
    });

  const d1 = await syncHostAccountBindingDetailed({ fetchFn: mockFetch });
  assert.equal(d1.account.bound, true);
  assert.equal(d1.remote_eligible, true);

  // Step 2: account suspended (remote_eligible=false)
  let ineligibleReason = null;
  nextPayload = {
    ...nextPayload,
    remote_eligible: false,
    remote_ineligible_reason: "account_suspended",
    remote_revoked_at: "2026-12-19T10:05:00Z",
  };
  await refreshHostAccountBinding({
    fetchFn: mockFetch,
    onRemoteIneligible: ({ reason }) => {
      ineligibleReason = reason;
    },
  });
  assert.equal(ineligibleReason, "account_suspended");

  // Step 3: unbound remotely
  let unboundCalled = false;
  nextPayload = {
    bound: false,
    host_id: "h-sync",
    remote_eligible: false,
    remote_ineligible_reason: "account_required_for_managed_tunnel",
  };
  await refreshHostAccountBinding({
    fetchFn: mockFetch,
    onUnbound: () => {
      unboundCalled = true;
    },
  });
  assert.equal(unboundCalled, true);
  assert.equal(readAccountBindingSummary().bound, false);
});

test("P849 T4: FrpAgent halts immediately with zero reconnect loop on 403 revocation codes while preserving P568 heartbeat rotation", async (t) => {
  const { dir } = makeTempConfigPath("oysterun-p849-frp-");
  t.after(() => rmSync(dir, { recursive: true, force: true }));

  for (const code of REMOTE_REVOCATION_ERROR_CODES) {
    assert.equal(isRemoteRevocationErrorCode(code), true);
  }
  assert.equal(
    extractCloudErrorCode(
      { headers: new Headers({ "X-Oysterun-Error-Code": "account_required_for_managed_tunnel" }) },
      {}
    ),
    "account_required_for_managed_tunnel"
  );

  const origFetch = globalThis.fetch;
  let revokedEvents = [];
  let fetchCount = 0;
  globalThis.fetch = async () => {
    fetchCount += 1;
    return new Response(
      JSON.stringify({ detail: { code: "account_required_for_managed_tunnel", message: "Account binding required" } }),
      {
        status: 403,
        headers: {
          "Content-Type": "application/json",
          "X-Oysterun-Error-Code": "account_required_for_managed_tunnel",
        },
      }
    );
  };
  t.after(() => {
    globalThis.fetch = origFetch;
  });

  const agent = new FrpAgent({
    deviceId: "h-p849frptest0001",
    backendUrl: "https://api.oysterun.com",
    localPort: 8802,
    deviceToken: "dev-tok",
    configDir: dir,
    onRevoked: (info) => revokedEvents.push(info),
  });

  await assert.rejects(() => agent.start(), /Account binding required|account_required_for_managed_tunnel|403/i);
  assert.equal(fetchCount, 1, "must NOT retry in a loop after 403 revocation");
  assert.equal(revokedEvents.length, 1);
  assert.equal(revokedEvents[0].code, "account_required_for_managed_tunnel");
  assert.equal(agent.status.revoked_code, "account_required_for_managed_tunnel");
  assert.equal(agent._stopping, true);
  assert.equal(agent._restartTimer, null, "must NOT schedule reconnect timer on revocation");

  const derived = deriveManagedTunnelRuntimeStatus({
    enabled: true,
    tunnelStatus: agent.status,
  });
  assert.equal(derived.status, "disabled");
  assert.equal(derived.reason, "account_required_for_managed_tunnel");
  assert.equal(derived.endpoint, null);
});

test("P849 T5: ManagedWebRtcSignalingService stop() closes active clients and triggers onRevoked on 403 revocation codes", async () => {
  const revoked = [];
  const svc = new ManagedWebRtcSignalingService({
    backendUrl: "https://api.oysterun.com",
    backendStage: "prod",
    deviceId: "h-rtc",
    deviceToken: "dev-tok",
    loopbackOrigin: "http://127.0.0.1:8802",
    buildCloudApiUrl: (p) => `https://api.oysterun.com${p}`,
    onRevoked: (info) => revoked.push(info),
    fetchImpl: async () =>
      new Response(
        JSON.stringify({ detail: { code: "host_abuse_suspended", message: "Host suspended" } }),
        {
          status: 403,
          headers: {
            "Content-Type": "application/json",
            "X-Oysterun-Error-Code": "host_abuse_suspended",
          },
        }
      ),
  });

  await assert.rejects(
    () => svc.cloudJson("/api/connectivity/turn-credential", { method: "POST", body: {} }),
    (err) => {
      assert.equal(err.code, "host_abuse_suspended");
      assert.doesNotMatch(err.message, /\[object Object\]/);
      return true;
    }
  );
  assert.equal(revoked.length, 1);
  assert.equal(revoked[0].code, "host_abuse_suspended");

  const closedCount = await svc.stop("remote_revoked");
  assert.equal(closedCount, 0);
  assert.equal(svc.storedUsageRetryTimer ?? null, null);
});

test("P849 T6: server.mjs wires on-demand local registration, dynamic zero-restart tunnel, Layer-3 teardown, cross-account Website safety, and /bug-reports/context boundary", () => {
  const serverSrc = readFileSync(resolve(__dirname, "server.mjs"), "utf8");
  assert.match(serverSrc, /let MANAGED_TUNNEL_ENABLED =/, "MANAGED_TUNNEL_ENABLED must be mutable for zero-restart dynamic activation/teardown");
  assert.match(serverSrc, /\/setup\/phone-pair\/start/, "server.mjs must expose POST /setup/phone-pair/start");
  assert.match(serverSrc, /\/setup\/phone-pair\/status/, "server.mjs must expose GET /setup/phone-pair/status");
  assert.match(serverSrc, /async function activateManagedTunnelRuntime\(/, "server.mjs must dynamically activate Managed Tunnel without restart");
  assert.match(serverSrc, /async function teardownManagedTunnelRuntime\(/, "server.mjs must support Layer-3 immediate teardown");
  assert.match(serverSrc, /dashboardSessions\.revokeBySource\("account"\)/, "Layer-3 teardown must revoke only account-derived dashboard sessions");
  assert.match(serverSrc, /function pauseSharedWebsitesOnOwnerChange\(/, "Cross-account Website safety must downgrade public/password sites to owner_only on owner_changed_on_rebind");
  assert.match(serverSrc, /web_access:\s*"owner_only"/, "Cross-account Website safety must persist owner_only");
  assert.match(serverSrc, /\/bug-reports\/context/, "server.mjs must expose GET /bug-reports/context");
  assert.match(serverSrc, /isRuntimeCapabilityOnly[\s\S]{0,300}bug-reports\/context|bug-reports\/context[\s\S]{0,400}isRuntimeCapabilityOnly/, "GET /bug-reports/context must reject runtime-capability (Agent) callers");
  assert.match(serverSrc, /connectionMode\s*=\s*"local"/, "ensureHostCloudRegistration must default to connection_mode: local");
});

const REPO_ROOT = resolve(__dirname, "..");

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
    await new Promise((r) => setTimeout(r, 100));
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

test("P849 S0-A2 T7: serve-time owner epoch blocks offline/unindexed/read-only public & password Websites after cross-account rebind until new owner re-enables", async () => {
  const tempHome = mkdtempSync(join(tmpdir(), "p849-a2-epoch-"));
  const configDir = join(tempHome, ".oysterun");
  const browseRoot = join(tempHome, "browse");
  const offlineVault = join(tempHome, "offline-vault");
  const logPath = join(tempHome, "host.log");
  const DASH_PASS = "p849-a2-dash-pass";
  const SITE_PASS = "p849-a2-site-pass";
  mkdirSync(configDir, { recursive: true });
  mkdirSync(browseRoot, { recursive: true });
  mkdirSync(offlineVault, { recursive: true });

  // Fake isolated Cloud returning Owner A first, then Owner B with owner_changed_on_rebind=true.
  let cloudBinding = {
    bound: true,
    bound_provider: "apple",
    bound_email_display: "owner-a@icloud.test",
    bound_user_id: "usr-owner-a",
    claimed_at: "2026-12-19T10:00:00Z",
    owner_changed_on_rebind: false,
    remote_eligible: true,
  };
  const fakeCloud = createHttpServer((req, res) => {
    const u = new URL(req.url, "http://127.0.0.1");
    if (u.pathname === "/v1/account/host-binding" && req.method === "GET") {
      res.writeHead(200, { "Content-Type": "application/json" });
      res.end(JSON.stringify(cloudBinding));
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
  const pwConfigPath = join(browseRoot, "pw-readonly", ".oysterun", "config.json");
  try {
    withIsolatedConfigDir(configDir, () => {
      writeConfig({
        port,
        site_port: sitePort,
        dashboard_user: "admin",
        dashboard_password_hash: hashDashboardPassword(DASH_PASS),
        default_browse_path: browseRoot,
        managed_tunnel_enabled: false,
        tunnel_provider: "none",
      });
      writeCloudIdentity({
        backend_url: cloudUrl,
        host_id: "h-p849a2host0001",
        device_id: "h-p849a2host0001",
        device_token: "synthetic-a2-token",
        host_credential: "synthetic-a2-token",
        bound: false,
      });
    });

    // Seed two Website project folders inside browseRoot.
    for (const [slug, html] of [
      ["pub-offline", "<!doctype html><h1>Offline Public Site</h1>"],
      ["pw-readonly", "<!doctype html><h1>Readonly Password Site</h1>"],
    ]) {
      mkdirSync(join(browseRoot, slug, ".oysterun", "site"), { recursive: true });
      writeFileSync(join(browseRoot, slug, ".oysterun", "site", "index.html"), html);
    }

    child = spawnIsolatedHost({ tempHome, configDir, browseRoot, port, sitePort, backendUrl: cloudUrl, logPath });
    await waitForHostReady(dash, sites, child, logPath);

    // Dashboard login as Host owner.
    const loginRes = await fetch(`${dash}/auth/login`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ username: "admin", password: DASH_PASS }),
    });
    assert.equal(loginRes.status, 200);
    const { token: dashToken } = await loginRes.json();
    const dashCookie = String(loginRes.headers.get("set-cookie") || "").split(";")[0];

    // Step 1: Owner A binds Host -> account_owner_epoch initializes to 0.
    const bindARes = await fetch(`${dash}/dev/preferences/account/bind-complete`, {
      method: "POST",
      headers: { Authorization: `Bearer ${dashToken}`, "Content-Type": "application/json" },
      body: "{}",
    });
    assert.equal(bindARes.status, 200);
    const epochAfterA = withIsolatedConfigDir(configDir, () => readAccountOwnerEpoch(readConfig()));
    assert.equal(epochAfterA, 0, "first bind must initialize account_owner_epoch to 0");

    // Step 2: Owner A publishes pub-offline (public) and pw-readonly (password).
    const setPubRes = await fetch(`${dash}/website/init`, {
      method: "POST",
      headers: { Authorization: `Bearer ${dashToken}`, "Content-Type": "application/json" },
      body: JSON.stringify({ agent_id: "pub-offline", access: "public" }),
    });
    assert.equal(setPubRes.status, 201, await setPubRes.clone().text());
    const pubCfg = JSON.parse(readFileSync(join(browseRoot, "pub-offline", ".oysterun", "config.json"), "utf8"));
    assert.equal(pubCfg.web.shared_owner_epoch, 0, "public website must be stamped with current owner epoch 0");

    const initPwRes = await fetch(`${dash}/website/init`, {
      method: "POST",
      headers: { Authorization: `Bearer ${dashToken}`, "Content-Type": "application/json" },
      body: JSON.stringify({ agent_id: "pw-readonly", access: "owner_only" }),
    });
    assert.equal(initPwRes.status, 201, await initPwRes.clone().text());
    const setPwPassRes = await fetch(`${dash}/website/password`, {
      method: "POST",
      headers: { Authorization: `Bearer ${dashToken}`, "Content-Type": "application/json" },
      body: JSON.stringify({ agent_id: "pw-readonly", password: SITE_PASS }),
    });
    assert.equal(setPwPassRes.status, 200, await setPwPassRes.clone().text());
    const setPwRes = await fetch(`${dash}/website/access`, {
      method: "PATCH",
      headers: { Authorization: `Bearer ${dashToken}`, "Content-Type": "application/json" },
      body: JSON.stringify({ agent_id: "pw-readonly", access: "password" }),
    });
    assert.equal(setPwRes.status, 200, await setPwRes.clone().text());
    const pwCfg = JSON.parse(readFileSync(pwConfigPath, "utf8"));
    assert.equal(pwCfg.web.shared_owner_epoch, 0, "password website must be stamped with current owner epoch 0");

    // Verify both serve to visitors under Owner A.
    const pubOpenA = await fetch(`${sites}/sites/pub-offline/`);
    assert.equal(pubOpenA.status, 200);
    assert.match(await pubOpenA.text(), /Offline Public Site/);

    const pwAuthA = await fetch(`${sites}/sites/pw-readonly/__auth`, {
      method: "POST",
      redirect: "manual",
      headers: { "Content-Type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({ password: SITE_PASS, next: "/sites/pw-readonly/" }).toString(),
    });
    assert.equal(pwAuthA.status, 302);
    const visitorPwCookie = String(pwAuthA.headers.get("set-cookie") || "").split(";")[0];
    assert.ok(visitorPwCookie);
    const pwOpenA = await fetch(`${sites}/sites/pw-readonly/`, {
      headers: { Cookie: visitorPwCookie },
    });
    assert.equal(pwOpenA.status, 200);
    assert.match(await pwOpenA.text(), /Readonly Password Site/);

    // Step 3: Move pub-offline offline (unindexed) & make pw-readonly config read-only so on-disk downgrade skips both!
    renameSync(join(browseRoot, "pub-offline"), join(offlineVault, "pub-offline"));
    chmodSync(pwConfigPath, 0o444);

    // Step 4: Cross-account rebind to Owner B -> account_owner_epoch increments 1 -> 2.
    cloudBinding = {
      bound: true,
      bound_provider: "google",
      bound_email_display: "owner-b@gmail.test",
      bound_user_id: "usr-owner-b",
      claimed_at: "2026-12-19T11:00:00Z",
      owner_changed_on_rebind: true,
      remote_eligible: true,
    };
    const bindBRes = await fetch(`${dash}/dev/preferences/account/bind-complete`, {
      method: "POST",
      headers: { Authorization: `Bearer ${dashToken}`, "Content-Type": "application/json" },
      body: "{}",
    });
    assert.equal(bindBRes.status, 200);
    const bindBJson = await bindBRes.json();
    assert.equal(bindBJson.owner_changed_on_rebind, true);
    const epochAfterB = withIsolatedConfigDir(configDir, () => readAccountOwnerEpoch(readConfig()));
    assert.equal(epochAfterB, 1, "cross-account rebind must increment account_owner_epoch to 1");

    // Step 5: Restore offline pub-offline & writable mode on pw-readonly; verify on-disk files/access/password stayed intact.
    renameSync(join(offlineVault, "pub-offline"), join(browseRoot, "pub-offline"));
    chmodSync(pwConfigPath, 0o644);
    assert.equal(
      JSON.parse(readFileSync(join(browseRoot, "pub-offline", ".oysterun", "config.json"), "utf8")).web.access,
      "public"
    );
    assert.equal(
      JSON.parse(readFileSync(join(browseRoot, "pw-readonly", ".oysterun", "local.json"), "utf8")).web.password,
      SITE_PASS,
      "local web.password must remain intact on disk"
    );
    // Trigger project index refresh via API read so pub-offline is discoverable again.
    await fetch(`${dash}/agents`, { headers: { Authorization: `Bearer ${dashToken}` } });

    // Step 6: HTTP serve-time enforcement MUST fail closed (treated as owner_only)!
    // First visitor GET triggers owner handoff redirect (never 200); after failed handoff attempt it returns 401.
    const pubHandoffTry = await fetch(`${sites}/sites/pub-offline/`, { redirect: "manual" });
    assert.equal(pubHandoffTry.status, 302, "offline-restored public site from prior owner must redirect to owner handoff, never 200");
    assert.match(String(pubHandoffTry.headers.get("location") || ""), /\/site-owner-handoff/);
    const pubAttemptCookie = String(pubHandoffTry.headers.get("set-cookie") || "").split(";")[0];
    const pubBlocked = await fetch(`${sites}/sites/pub-offline/`, {
      redirect: "manual",
      headers: { Cookie: pubAttemptCookie },
    });
    assert.equal(pubBlocked.status, 401, "offline-restored public site from prior owner must be denied (401) after failed handoff");

    const pwLoginBlocked = await fetch(`${sites}/sites/pw-readonly/__login`, { redirect: "manual" });
    assert.equal(pwLoginBlocked.status, 404, "stale-epoch password site __login must return 404");

    const pwAuthBlocked = await fetch(`${sites}/sites/pw-readonly/__auth`, {
      method: "POST",
      redirect: "manual",
      headers: { "Content-Type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({ password: SITE_PASS, next: "/sites/pw-readonly/" }).toString(),
    });
    assert.equal(pwAuthBlocked.status, 404, "stale-epoch password site __auth must return 404");

    const pwCookieBlocked = await fetch(`${sites}/sites/pw-readonly/`, {
      redirect: "manual",
      headers: { Cookie: `${visitorPwCookie}; oysterun_site_handoff_attempt=1` },
    });
    assert.equal(pwCookieBlocked.status, 401, "prior owner visitor password cookie must be denied (401) after owner epoch change");

    // Authenticated Owner B (via owner handoff) CAN still view locally.
    const handoffStart = await fetch(`${sites}/sites/pub-offline/`, { redirect: "manual" });
    assert.equal(handoffStart.status, 302);
    const handoffLoc = handoffStart.headers.get("location");
    const handoffResp = await fetch(handoffLoc, {
      redirect: "manual",
      headers: { Cookie: dashCookie },
    });
    assert.equal(handoffResp.status, 302);
    const redeemResp = await fetch(handoffResp.headers.get("location"), { redirect: "manual" });
    assert.equal(redeemResp.status, 302);
    const ownerSiteCookie = String(redeemResp.headers.get("set-cookie") || "").split(";")[0];
    const ownerView = await fetch(`${sites}/sites/pub-offline/`, {
      headers: { Cookie: ownerSiteCookie },
    });
    assert.equal(ownerView.status, 200, "new owner must still be able to preview locally as owner");

    // Step 7: New Owner B explicitly re-enables public sharing -> stamps epoch 2 -> unauthenticated visitor gets 200 again!
    const reenableRes = await fetch(`${dash}/website/access`, {
      method: "PATCH",
      headers: { Authorization: `Bearer ${dashToken}`, "Content-Type": "application/json" },
      body: JSON.stringify({ agent_id: "pub-offline", access: "public" }),
    });
    assert.equal(reenableRes.status, 200, await reenableRes.clone().text());
    const pubCfgAfter = JSON.parse(readFileSync(join(browseRoot, "pub-offline", ".oysterun", "config.json"), "utf8"));
    assert.equal(pubCfgAfter.web.shared_owner_epoch, 1, "re-enabling sharing must stamp new owner epoch 1");
    const pubOpenB = await fetch(`${sites}/sites/pub-offline/`, { redirect: "manual" });
    assert.equal(pubOpenB.status, 200, "public site must be accessible again only after new owner explicitly re-enables");
  } finally {
    try {
      chmodSync(pwConfigPath, 0o644);
    } catch {}
    await stopIsolatedHost(child);
    await new Promise((done) => fakeCloud.close(done));
    rmSync(tempHome, { recursive: true, force: true });
  }
});

test("P849 S1-A5 T8: Host-side background bind-code poller activates Managed Tunnel with ZERO browser status polls and cancels older pollers", async () => {
  const tempHome = mkdtempSync(join(tmpdir(), "p849-a5-bgpoll-"));
  const configDir = join(tempHome, ".oysterun");
  const browseRoot = join(tempHome, "browse");
  const logPath = join(tempHome, "host.log");
  const DASH_PASS = "p849-a5-dash-pass";
  mkdirSync(configDir, { recursive: true });
  mkdirSync(browseRoot, { recursive: true });

  let issuedCount = 0;
  const pollsByCode = new Map();
  const fakeCloud = createHttpServer((req, res) => {
    const u = new URL(req.url, "http://127.0.0.1");
    if (u.pathname === "/v1/account/bind-code" && req.method === "POST") {
      issuedCount += 1;
      const code = `bind-bg-${issuedCount}`;
      res.writeHead(200, { "Content-Type": "application/json" });
      res.end(
        JSON.stringify({
          bind_code: code,
          host_id: "h-p849a5host0001",
          host_display_name: "BG Poller Mac",
          expires_at: new Date(Date.now() + 600_000).toISOString(),
          expires_in_seconds: 600,
        })
      );
      return;
    }
    if (u.pathname === "/v1/account/bind-code/status" && req.method === "GET") {
      const code = u.searchParams.get("bind_code") || "";
      const n = (pollsByCode.get(code) || 0) + 1;
      pollsByCode.set(code, n);
      // For bind-bg-1: always pending (we will supersede it with bind-bg-2).
      if (code === "bind-bg-1") {
        res.writeHead(200, { "Content-Type": "application/json" });
        res.end(JSON.stringify({ status: "pending", bound: false, host_id: "h-p849a5host0001" }));
        return;
      }
      // For bind-bg-2: 1st poll pending, 2nd poll transient 503 error, 3rd poll bound!
      if (n === 1) {
        res.writeHead(200, { "Content-Type": "application/json" });
        res.end(JSON.stringify({ status: "pending", bound: false, host_id: "h-p849a5host0001" }));
        return;
      }
      if (n === 2) {
        res.writeHead(503, { "Content-Type": "application/json" });
        res.end(JSON.stringify({ detail: "transient cloud hiccup" }));
        return;
      }
      res.writeHead(200, { "Content-Type": "application/json" });
      res.end(
        JSON.stringify({
          status: "bound",
          bound: true,
          host_id: "h-p849a5host0001",
          bound_provider: "apple",
          bound_email_display: "bg-owner@icloud.test",
          bound_user_id: "usr-bg-owner",
          claimed_at: "2026-12-19T12:00:00Z",
          owner_changed_on_rebind: false,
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
    withIsolatedConfigDir(configDir, () => {
      writeConfig({
        port,
        site_port: sitePort,
        dashboard_user: "admin",
        dashboard_password_hash: hashDashboardPassword(DASH_PASS),
        default_browse_path: browseRoot,
        managed_tunnel_enabled: false,
        tunnel_provider: "none",
      });
      writeCloudIdentity({
        backend_url: cloudUrl,
        host_id: "h-p849a5host0001",
        device_id: "h-p849a5host0001",
        device_token: "synthetic-a5-token",
        host_credential: "synthetic-a5-token",
        bound: false,
      });
    });

    child = spawnIsolatedHost({
      tempHome,
      configDir,
      browseRoot,
      port,
      sitePort,
      backendUrl: cloudUrl,
      logPath,
      extraEnv: { OYSTERUN_PHONE_PAIR_POLL_INTERVAL_MS: "200" },
    });
    await waitForHostReady(dash, sites, child, logPath);

    const loginRes = await fetch(`${dash}/auth/login`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ username: "admin", password: DASH_PASS }),
    });
    assert.equal(loginRes.status, 200);
    const { token: dashToken } = await loginRes.json();

    // Start first bind_code (bind-bg-1), then immediately supersede with second bind_code (bind-bg-2).
    const start1 = await fetch(`${dash}/setup/phone-pair/start`, {
      method: "POST",
      headers: { Authorization: `Bearer ${dashToken}`, "Content-Type": "application/json" },
      body: "{}",
    });
    assert.equal(start1.status, 200);
    assert.equal((await start1.json()).bind_code, "bind-bg-1");

    const start2 = await fetch(`${dash}/setup/phone-pair/start`, {
      method: "POST",
      headers: { Authorization: `Bearer ${dashToken}`, "Content-Type": "application/json" },
      body: "{}",
    });
    assert.equal(start2.status, 200);
    assert.equal((await start2.json()).bind_code, "bind-bg-2");

    // ZERO browser GET /setup/phone-pair/status calls! Wait for Host's own background poller to activate tunnel.
    const deadline = Date.now() + 10_000;
    let activated = false;
    while (Date.now() < deadline) {
      const cfg = withIsolatedConfigDir(configDir, () => readConfig());
      const id = withIsolatedConfigDir(configDir, () => readCloudIdentity());
      if (cfg.managed_tunnel_enabled === true && id.bound_user_id === "usr-bg-owner") {
        activated = true;
        break;
      }
      await new Promise((r) => setTimeout(r, 150));
    }
    assert.equal(activated, true, "Host background poller must activate Managed Tunnel without any browser status poll");
    const countAfterBind = pollsByCode.get("bind-bg-2") || 0;
    assert.ok(countAfterBind >= 3, `expected >= 3 background polls (pending -> 503 -> bound), got ${countAfterBind}`);

    // Verify background poller stopped cleanly after reaching terminal bound state and older poller stayed cancelled.
    await new Promise((r) => setTimeout(r, 600));
    assert.equal(pollsByCode.get("bind-bg-2"), countAfterBind, "background poller must stop after reaching bound");
    assert.ok((pollsByCode.get("bind-bg-1") || 0) <= 1, "older bind_code poller must be cancelled when a new bind_code starts");
  } finally {
    await stopIsolatedHost(child);
    await new Promise((done) => fakeCloud.close(done));
    rmSync(tempHome, { recursive: true, force: true });
  }
});

test("P849 A6 T9: buildHostAccountReturnUrl omits return_url for clientKind='cli' / omitReturnUrl while keeping browser & app unchanged", () => {
  assert.equal(
    buildHostAccountReturnUrl({
      clientKind: "cli",
      returnOrigin: "http://localhost:8802",
      localUrl: "http://localhost:8802",
    }),
    null,
    "CLI bind must never emit a localhost return_url"
  );
  assert.equal(
    buildHostAccountReturnUrl({
      omitReturnUrl: true,
      returnOrigin: "http://localhost:8802",
      localUrl: "http://localhost:8802",
    }),
    null,
    "omitReturnUrl must omit return_url"
  );
  assert.equal(
    buildHostAccountReturnUrl({
      clientKind: "web",
      returnOrigin: "http://localhost:8802",
    }),
    "http://localhost:8802/app/settings?account_bind_return=1",
    "browser return_url behavior must remain unchanged"
  );
  assert.equal(
    buildHostAccountReturnUrl({
      clientKind: "app",
      localUrl: "http://localhost:8802",
    }),
    APP_ACCOUNT_BIND_RETURN_URL,
    "app return_url behavior must remain unchanged"
  );
});

test("P849 A6 T10: live isolated Host + `oysterun bind` (daemon path) dynamically activates Managed Tunnel on same PID with zero localhost return_to", async () => {
  const tempHome = mkdtempSync(join(tmpdir(), "p849-a6-daemon-"));
  const configDir = join(tempHome, ".oysterun");
  const browseRoot = join(tempHome, "browse");
  const logPath = join(tempHome, "host.log");
  const fakeFrpcPath = join(tempHome, "fake-frpc.sh");
  const DASH_PASS = "p849-a6-dash-pass";
  mkdirSync(configDir, { recursive: true });
  mkdirSync(browseRoot, { recursive: true });

  // Synthetic pinned frpc stub (prints pinned FRP_VERSION on --version, exits 0 on verify, and proxy-ready lines on -c).
  writeFileSync(
    fakeFrpcPath,
    `#!/bin/sh
if [ "$1" = "--version" ]; then
  echo "${FRP_VERSION}"
  exit 0
fi
if [ "$1" = "verify" ]; then
  echo "frpc: the configuration file syntax is ok"
  exit 0
fi
echo "login to server success"
echo "[bootstrap] start proxy success"
trap 'exit 0' TERM INT
while true; do sleep 1; done
`,
    { encoding: "utf8", mode: 0o755 }
  );
  chmodSync(fakeFrpcPath, 0o755);

  const routeToken = "aclitest23456723";
  const expectedRemoteUrl = `https://h-${routeToken}.tunnel.oysterun.com`;
  const registerPayloads = [];
  const bindCodeRequests = [];
  let statusPolls = 0;
  let hostId = "h-p849a6host0001";

  const fakeCloud = createHttpServer((req, res) => {
    const u = new URL(req.url, "http://127.0.0.1");
    let raw = "";
    req.on("data", (chunk) => {
      raw += chunk;
    });
    req.on("end", () => {
      const jsonBody = raw ? JSON.parse(raw) : {};
      if (u.pathname === "/api/device/register" && req.method === "POST") {
        registerPayloads.push(jsonBody);
        res.writeHead(200, { "Content-Type": "application/json" });
        res.end(
          JSON.stringify({
            host_id: hostId,
            device_id: hostId,
            host_credential: "synthetic-a6-device-token",
            device_token: "synthetic-a6-device-token",
            device_signing_public_key: "synthetic-a6-pub-key",
            device_signing_kid: "kid-a6",
          })
        );
        return;
      }
      if (u.pathname === "/v1/account/bind-code" && req.method === "POST") {
        bindCodeRequests.push(jsonBody);
        const code = "bind-a6-live-001";
        const loginUrl = jsonBody.return_url
          ? `https://oysterun.com/account/login?intent=bind&bind_code=${code}&return_to=${encodeURIComponent(jsonBody.return_url)}`
          : `https://oysterun.com/account/login?intent=bind&bind_code=${code}`;
        res.writeHead(200, { "Content-Type": "application/json" });
        res.end(
          JSON.stringify({
            bind_code: code,
            host_id: hostId,
            host_display_name: "Headless Ubuntu VM",
            expires_at: new Date(Date.now() + 600_000).toISOString(),
            expires_in_seconds: 600,
            login_url: loginUrl,
          })
        );
        return;
      }
      if (u.pathname === "/v1/account/bind-code/status" && req.method === "GET") {
        statusPolls += 1;
        res.writeHead(200, { "Content-Type": "application/json" });
        if (statusPolls < 2) {
          res.end(JSON.stringify({ status: "pending", bound: false, host_id: hostId }));
          return;
        }
        res.end(
          JSON.stringify({
            status: "bound",
            bound: true,
            host_id: hostId,
            bound_provider: "google",
            bound_email_display: "ssh-owner@gmail.test",
            bound_user_id: "usr-ssh-owner",
            claimed_at: "2026-12-20T09:00:00Z",
            owner_changed_on_rebind: false,
          })
        );
        return;
      }
      if (u.pathname === "/api/connectivity/host/route" && req.method === "POST") {
        res.writeHead(200, { "Content-Type": "application/json" });
        res.end(
          JSON.stringify({
            host_id: hostId,
            route_id: "route-a6-1",
            route_token: routeToken,
            route_epoch: 1,
            managed_endpoint: expectedRemoteUrl,
            public_endpoint: expectedRemoteUrl,
            status: "healthy",
            healthy: true,
          })
        );
        return;
      }
      if (u.pathname === "/api/connectivity/host/connector-credential" && req.method === "POST") {
        res.writeHead(200, { "Content-Type": "application/json" });
        res.end(
          JSON.stringify({
            credential: "synthetic-connector-cred-a6",
            credential_id: "cred-a6-1",
            credential_kind: "connector",
            host_id: hostId,
            route_id: "route-a6-1",
            route_epoch: 1,
            expires_at: new Date(Date.now() + 3600_000).toISOString(),
          })
        );
        return;
      }
      res.writeHead(200, { "Content-Type": "application/json" });
      res.end(JSON.stringify({ ok: true }));
    });
  });
  await new Promise((done) => fakeCloud.listen(0, "127.0.0.1", done));
  const cloudUrl = `http://127.0.0.1:${fakeCloud.address().port}`;
  const port = await reserveFreePort();
  const sitePort = await reserveFreePort();
  const dash = `http://127.0.0.1:${port}`;
  const sites = `http://127.0.0.1:${sitePort}`;

  let child = null;
  try {
    // Seed a truly Local-only Host with ZERO prior Cloud registration!
    withIsolatedConfigDir(configDir, () => {
      writeConfig({
        display_name: "Headless Ubuntu VM",
        port,
        site_port: sitePort,
        dashboard_user: "admin",
        dashboard_password_hash: hashDashboardPassword(DASH_PASS),
        default_browse_path: browseRoot,
        managed_tunnel_enabled: false,
        tunnel_provider: "none",
        backend_url: cloudUrl,
      });
    });

    child = spawnIsolatedHost({
      tempHome,
      configDir,
      browseRoot,
      port,
      sitePort,
      backendUrl: cloudUrl,
      logPath,
      extraEnv: {
        OYSTERUN_PHONE_PAIR_POLL_INTERVAL_MS: "150",
        OYSTERUN_FRPC_PATH: fakeFrpcPath,
      },
    });
    await waitForHostReady(dash, sites, child, logPath);
    const initialPid = child.pid;
    assert.equal(registerPayloads.length, 0, "Local-only Host boot must NOT register with Cloud before explicit bind");

    // Auth boundary check: unauthenticated & wrong-token calls to /setup/phone-pair/start must still fail closed (401).
    const unauthRes = await fetch(`${dash}/setup/phone-pair/start`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ client_kind: "cli" }),
    });
    assert.equal(unauthRes.status, 401, "unauthenticated /setup/phone-pair/start must fail with 401");
    const badTokRes = await fetch(`${dash}/setup/phone-pair/start`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        [LOCAL_SERVICE_CONTROL_HEADER]: "wrong-token",
      },
      body: JSON.stringify({ client_kind: "cli" }),
    });
    assert.equal(badTokRes.status, 401, "invalid local service-control token must fail with 401");

    // Run real CLI `bin/oysterun.mjs bind` in a headless SSH-like env (no DISPLAY/WAYLAND_DISPLAY).
    const cliEnv = {};
    for (const [k, v] of Object.entries(process.env)) {
      if (!k.startsWith("OYSTERUN_") && k !== "DISPLAY" && k !== "WAYLAND_DISPLAY") {
        cliEnv[k] = v;
      }
    }
    Object.assign(cliEnv, {
      HOME: tempHome,
      OYSTERUN_CONFIG_DIR: configDir,
      OYSTERUN_CLI_BIND_POLL_INTERVAL_MS: "150",
      SSH_CONNECTION: "198.51.100.10 50000 198.51.100.20 22",
    });

    const cliRun = await new Promise((resolveRun, rejectRun) => {
      const cli = spawn(process.execPath, [join(REPO_ROOT, "bin/oysterun.mjs"), "bind"], {
        cwd: REPO_ROOT,
        env: cliEnv,
        stdio: ["ignore", "pipe", "pipe"],
      });
      let stdout = "";
      let stderr = "";
      cli.stdout.on("data", (c) => {
        stdout += c;
      });
      cli.stderr.on("data", (c) => {
        stderr += c;
      });
      const timer = setTimeout(() => cli.kill("SIGKILL"), 20_000);
      cli.on("error", rejectRun);
      cli.on("close", (status) => {
        clearTimeout(timer);
        resolveRun({ status, stdout, stderr });
      });
    });

    assert.equal(cliRun.status, 0, `oysterun bind failed: ${cliRun.stderr}\n${cliRun.stdout}`);
    // 1. Minimal local registration happened on demand with connection_mode: "local".
    assert.equal(registerPayloads.length, 1);
    assert.equal(registerPayloads[0].connection_mode, "local");
    // 2. Cloud bind-code request had return_url === null and host_url === null (ZERO localhost).
    assert.equal(bindCodeRequests.length, 1);
    assert.equal(bindCodeRequests[0].return_url, null);
    assert.equal(bindCodeRequests[0].host_url, null);
    // 3. Output contains Binding QR, clickable Cloud login_url without localhost return_to, and active remote URL!
    assert.match(cliRun.stdout, /Option 1 — Scan with the Oysterun Phone App:/);
    assert.match(cliRun.stdout, /█|▄|▀/, "Option 1 must render terminal Binding QR");
    assert.match(
      cliRun.stdout,
      /https:\/\/oysterun\.com\/account\/login\?intent=bind&bind_code=bind-a6-live-001/
    );
    assert.doesNotMatch(cliRun.stdout, /return_to=.*localhost/i, "CLI login_url must contain ZERO localhost return_to");
    assert.doesNotMatch(cliRun.stdout, /synthetic-a6-device-token/, "CLI output must contain ZERO device_token secret");
    assert.match(cliRun.stdout, new RegExp(`Remote URL:\\s+${expectedRemoteUrl.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}/app/sessions`));

    // 4. Verify Host stayed running on the EXACT SAME PID (zero restart!) and is now Remote Ready.
    assert.equal(child.exitCode, null, "Host must remain running without restart");
    const serviceToken = readLocalServiceControlToken({ configDir }).token;
    const finalStatusRes = await fetch(
      `${dash}/setup/phone-pair/status?bind_code=bind-a6-live-001`,
      { headers: { [LOCAL_SERVICE_CONTROL_HEADER]: serviceToken } }
    );
    assert.equal(finalStatusRes.status, 200);
    const finalStatus = await finalStatusRes.json();
    assert.equal(finalStatus.pid, initialPid, "dynamic Managed Tunnel activation must keep exact same Host PID");
    assert.equal(finalStatus.remote_ready, true);
    assert.equal(finalStatus.remote_url, expectedRemoteUrl);
  } finally {
    await stopIsolatedHost(child);
    await new Promise((done) => fakeCloud.close(done));
    rmSync(tempHome, { recursive: true, force: true });
  }
});

test("P849 A6 T11: `oysterun bind` stopped-daemon fallback & interactive app-download QR toggle + Local-only privacy invariant", async () => {
  const tempHome = mkdtempSync(join(tmpdir(), "p849-a6-stopped-"));
  const configDir = join(tempHome, ".oysterun");
  const browseRoot = join(tempHome, "browse");
  mkdirSync(configDir, { recursive: true });
  mkdirSync(browseRoot, { recursive: true });

  const unusedPort = await reserveFreePort();
  const registerCalls = [];
  const bindCalls = [];
  let statusPolls = 0;

  const fakeCloud = createHttpServer((req, res) => {
    const u = new URL(req.url, "http://127.0.0.1");
    let raw = "";
    req.on("data", (c) => {
      raw += c;
    });
    req.on("end", () => {
      const jsonBody = raw ? JSON.parse(raw) : {};
      if (u.pathname === "/api/device/register" && req.method === "POST") {
        registerCalls.push(jsonBody);
        res.writeHead(200, { "Content-Type": "application/json" });
        res.end(
          JSON.stringify({
            host_id: "h-p849a6stopped1",
            device_id: "h-p849a6stopped1",
            host_credential: "synthetic-a6-stopped-tok",
            device_token: "synthetic-a6-stopped-tok",
            device_signing_public_key: "synthetic-pub",
            device_signing_kid: "kid-stopped",
          })
        );
        return;
      }
      if (u.pathname === "/v1/account/bind-code" && req.method === "POST") {
        bindCalls.push(jsonBody);
        res.writeHead(200, { "Content-Type": "application/json" });
        res.end(
          JSON.stringify({
            bind_code: "bind-a6-stopped-001",
            host_id: "h-p849a6stopped1",
            host_display_name: "Stopped SSH Host",
            expires_at: new Date(Date.now() + 600_000).toISOString(),
            expires_in_seconds: 600,
            login_url: "https://oysterun.com/account/login?intent=bind&bind_code=bind-a6-stopped-001",
          })
        );
        return;
      }
      if (u.pathname === "/v1/account/bind-code/status" && req.method === "GET") {
        statusPolls += 1;
        res.writeHead(200, { "Content-Type": "application/json" });
        if (statusPolls === 1) {
          res.end(JSON.stringify({ status: "pending", bound: false, host_id: "h-p849a6stopped1" }));
          return;
        }
        res.end(
          JSON.stringify({
            status: "bound",
            bound: true,
            host_id: "h-p849a6stopped1",
            bound_provider: "apple",
            bound_email_display: "stopped-owner@icloud.test",
            bound_user_id: "usr-stopped-owner",
            claimed_at: "2026-12-20T09:05:00Z",
            owner_changed_on_rebind: false,
          })
        );
        return;
      }
      res.writeHead(200, { "Content-Type": "application/json" });
      res.end(JSON.stringify({ ok: true }));
    });
  });
  await new Promise((done) => fakeCloud.listen(0, "127.0.0.1", done));
  const cloudUrl = `http://127.0.0.1:${fakeCloud.address().port}`;

  try {
    // Part A: Unattended `setup.mjs --non-interactive --local-only` MUST emit ZERO QR & ZERO Cloud registration!
    const setupEnv = {
      ...process.env,
      PATH: "/usr/bin:/bin",
      HOME: tempHome,
      OYSTERUN_CONFIG_DIR: configDir,
      OYSTERUN_BACKEND_URL: cloudUrl,
    };
    const setupRun = await new Promise((resolveRun, rejectRun) => {
      const p = spawn(
        process.execPath,
        [
          join(REPO_ROOT, "host-service/setup.mjs"),
          "--non-interactive",
          "--local-only",
          "--port",
          String(unusedPort),
          "--display-name",
          "Stopped SSH Host",
          "--default-browse-root",
          browseRoot,
          "--dashboard-password",
          "p849-a6-pass",
          "--backend-url",
          cloudUrl,
        ],
        { cwd: REPO_ROOT, env: setupEnv, stdio: ["ignore", "pipe", "pipe"] }
      );
      let stdout = "";
      let stderr = "";
      p.stdout.on("data", (c) => {
        stdout += c;
      });
      p.stderr.on("data", (c) => {
        stderr += c;
      });
      const t = setTimeout(() => p.kill("SIGKILL"), 20_000);
      p.on("error", rejectRun);
      p.on("close", (status) => {
        clearTimeout(t);
        resolveRun({ status, stdout, stderr });
      });
    });
    assert.equal(setupRun.status, 0, `setup.mjs --non-interactive --local-only failed: ${setupRun.stderr}`);
    assert.doesNotMatch(setupRun.stdout, /█|▄|▀/, "unattended/Local-only setup must emit ZERO QR codes");
    assert.equal(registerCalls.length, 0, "unattended/Local-only setup must perform ZERO Cloud registration");
    assert.equal(bindCalls.length, 0, "unattended/Local-only setup must NOT start account binding");

    // Part B: Direct `runCliAccountBind` with user answering `n` to "already have app" prints download QR + Binding QR.
    const qrPayloadsSeen = [];
    const lines = [];
    const prevCfgDir = process.env.OYSTERUN_CONFIG_DIR;
    const prevBackendUrl = process.env.OYSTERUN_BACKEND_URL;
    process.env.OYSTERUN_CONFIG_DIR = configDir;
    process.env.OYSTERUN_BACKEND_URL = cloudUrl;
    let result;
    try {
      result = await runCliAccountBind({
        port: unusedPort,
        configDir,
        pollIntervalMs: 60,
        promptYesNoDefaultYes: async () => false,
        print: (line) => lines.push(line),
        printError: (line) => lines.push(`ERR:${line}`),
        printQr: (payload) => qrPayloadsSeen.push(payload),
      });
    } finally {
      if (prevCfgDir === undefined) delete process.env.OYSTERUN_CONFIG_DIR;
      else process.env.OYSTERUN_CONFIG_DIR = prevCfgDir;
      if (prevBackendUrl === undefined) delete process.env.OYSTERUN_BACKEND_URL;
      else process.env.OYSTERUN_BACKEND_URL = prevBackendUrl;
    }
    assert.equal(result.ok, true, `stopped fallback failed: ${lines.join("\n")}`);
    assert.equal(result.mode, "stopped_fallback");
    assert.equal(result.status, "bound");
    assert.equal(registerCalls.length, 1);
    assert.equal(registerCalls[0].connection_mode, "local");
    assert.equal(bindCalls.length, 1);
    assert.equal(bindCalls[0].return_url, null);
    assert.equal(qrPayloadsSeen.length, 2, "answering n to phone App prompt must emit download QR + binding QR");
    assert.equal(qrPayloadsSeen[0], "https://oysterun.com/download");
    const parsedBindQr = JSON.parse(qrPayloadsSeen[1]);
    assert.equal(parsedBindQr.type, "oysterun_account_bind");
    assert.equal(parsedBindQr.version, 1);
    assert.equal(parsedBindQr.bind_code, "bind-a6-stopped-001");
    assert.doesNotMatch(qrPayloadsSeen[1], /tunnel\.oysterun\.com|synthetic-a6-stopped-tok|password/i);

    const outputText = lines.join("\n");
    assert.match(outputText, /oysterun service:start/);
    assert.match(outputText, /oysterun start/);
    const updatedCfg = withIsolatedConfigDir(configDir, () => readConfig());
    assert.equal(updatedCfg.managed_tunnel_enabled, true, "stopped fallback must persist managed_tunnel_enabled=true after bind");
    const boundSummary = withIsolatedConfigDir(configDir, () => readAccountBindingSummary());
    assert.equal(boundSummary.bound, true);
    assert.equal(boundSummary.bound_user_id, "usr-stopped-owner");
  } finally {
    await new Promise((done) => fakeCloud.close(done));
    rmSync(tempHome, { recursive: true, force: true });
  }
});

test("P849 S0-A2 T12 (UAT-10 post-restart): stale owner_changed_on_rebind=true from Cloud never wipes Account B's newly published Website on Host restart", async () => {
  const tempHome = mkdtempSync(join(tmpdir(), "p849-uat10-postrestart-"));
  const configDir = join(tempHome, ".oysterun");
  const browseRoot = join(tempHome, "browse");
  const logPath = join(tempHome, "host.log");
  const DASH_PASS = "p849-uat10-dash-pass";
  mkdirSync(configDir, { recursive: true });
  mkdirSync(browseRoot, { recursive: true });

  // Cloud initially binds Account A, then rebinds Account B and KEEPS returning
  // owner_changed_on_rebind: true for Account B on every subsequent host-binding poll/restart!
  let cloudBinding = {
    bound: true,
    bound_provider: "apple",
    bound_email_display: "owner-a@icloud.test",
    bound_user_id: "usr-owner-a",
    claimed_at: "2026-12-20T01:00:00Z",
    owner_changed_on_rebind: false,
    remote_eligible: true,
  };
  const fakeCloud = createHttpServer((req, res) => {
    const u = new URL(req.url, "http://127.0.0.1");
    if (u.pathname === "/v1/account/host-binding" && req.method === "GET") {
      res.writeHead(200, { "Content-Type": "application/json" });
      res.end(JSON.stringify(cloudBinding));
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
    withIsolatedConfigDir(configDir, () => {
      writeConfig({
        port,
        site_port: sitePort,
        dashboard_user: "admin",
        dashboard_password_hash: hashDashboardPassword(DASH_PASS),
        default_browse_path: browseRoot,
        managed_tunnel_enabled: false,
        tunnel_provider: "none",
      });
      writeCloudIdentity({
        backend_url: cloudUrl,
        host_id: "h-p849uat10host1",
        device_id: "h-p849uat10host1",
        device_token: "synthetic-uat10-token",
        host_credential: "synthetic-uat10-token",
        bound: false,
      });
    });

    mkdirSync(join(browseRoot, "b-published", ".oysterun", "site"), { recursive: true });
    writeFileSync(join(browseRoot, "b-published", ".oysterun", "site", "index.html"), "<!doctype html><h1>Account B Site</h1>");

    child = spawnIsolatedHost({ tempHome, configDir, browseRoot, port, sitePort, backendUrl: cloudUrl, logPath });
    await waitForHostReady(dash, sites, child, logPath);

    const loginRes = await fetch(`${dash}/auth/login`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ username: "admin", password: DASH_PASS }),
    });
    assert.equal(loginRes.status, 200);
    const { token: dashToken } = await loginRes.json();

    // 1. Bind Account A -> epoch 0.
    assert.equal(
      (await fetch(`${dash}/dev/preferences/account/bind-complete`, {
        method: "POST",
        headers: { Authorization: `Bearer ${dashToken}`, "Content-Type": "application/json" },
        body: "{}",
      })).status,
      200
    );

    // 2. Cross-account rebind to Account B -> epoch 1, owner_changed_on_rebind=true ONCE.
    cloudBinding = {
      bound: true,
      bound_provider: "google",
      bound_email_display: "owner-b@gmail.test",
      bound_user_id: "usr-owner-b",
      claimed_at: "2026-12-20T02:00:00Z",
      owner_changed_on_rebind: true,
      remote_eligible: true,
    };
    const rebindRes = await fetch(`${dash}/dev/preferences/account/bind-complete`, {
      method: "POST",
      headers: { Authorization: `Bearer ${dashToken}`, "Content-Type": "application/json" },
      body: "{}",
    });
    assert.equal(rebindRes.status, 200);
    assert.equal((await rebindRes.json()).owner_changed_on_rebind, true);
    assert.equal(withIsolatedConfigDir(configDir, () => readAccountOwnerEpoch(readConfig())), 1);

    // 3. Account B publishes b-published as public (stamped epoch 1).
    const pubRes = await fetch(`${dash}/website/init`, {
      method: "POST",
      headers: { Authorization: `Bearer ${dashToken}`, "Content-Type": "application/json" },
      body: JSON.stringify({ agent_id: "b-published", access: "public" }),
    });
    assert.equal(pubRes.status, 201, await pubRes.clone().text());
    assert.equal((await fetch(`${sites}/sites/b-published/`, { redirect: "manual" })).status, 200);

    // 4. Restart Host while Cloud STILL returns owner_changed_on_rebind: true for the SAME Account B bind!
    await stopIsolatedHost(child);
    child = spawnIsolatedHost({ tempHome, configDir, browseRoot, port, sitePort, backendUrl: cloudUrl, logPath });
    await waitForHostReady(dash, sites, child, logPath);

    // Trigger sync on restarted Host (exact same path as startup / Host Preferences sync).
    const resyncRes = await fetch(`${dash}/dev/preferences/account/bind-complete`, {
      method: "POST",
      headers: { Authorization: `Bearer ${dashToken}`, "Content-Type": "application/json" },
      body: "{}",
    });
    assert.equal(resyncRes.status, 200);
    const resyncJson = await resyncRes.json();
    assert.equal(
      resyncJson.owner_changed_on_rebind,
      false,
      "subsequent sync/restart for already-processed (bound_user_id, claimed_at) must report owner_changed_on_rebind=false"
    );
    assert.equal(
      withIsolatedConfigDir(configDir, () => readAccountOwnerEpoch(readConfig())),
      1,
      "account_owner_epoch must stay at 1 after restart under same Account B"
    );

    // Account B's newly published Website MUST remain public & serve HTTP 200!
    const siteCfg = JSON.parse(readFileSync(join(browseRoot, "b-published", ".oysterun", "config.json"), "utf8"));
    assert.equal(siteCfg.web.access, "public", "Account B's site must NOT be wiped to owner_only on restart");
    assert.equal(siteCfg.web.shared_owner_epoch, 1);
    const visitorAfterRestart = await fetch(`${sites}/sites/b-published/`, { redirect: "manual" });
    assert.equal(visitorAfterRestart.status, 200, "Account B's published site must still serve HTTP 200 after restart");
  } finally {
    await stopIsolatedHost(child);
    await new Promise((done) => fakeCloud.close(done));
    rmSync(tempHome, { recursive: true, force: true });
  }
});

test("P849 S0-A3 T13 (UAT-11 Ledger 4): connectivity_route_suspended triggers immediate Layer-3 teardown to local_only and revokes account dashboard sessions", async () => {
  assert.equal(
    isRemoteRevocationErrorCode("connectivity_route_suspended"),
    true,
    "connectivity_route_suspended must be recognized as a remote revocation error code"
  );
  // Real Cloud attaches X-Oysterun-Error-Code: http_403 on plain HTTPException(403, detail="connectivity_route_suspended").
  assert.equal(
    extractCloudErrorCode(
      { headers: new Headers({ "X-Oysterun-Error-Code": "http_403" }) },
      { detail: "connectivity_route_suspended" }
    ),
    "connectivity_route_suspended",
    "extractCloudErrorCode must treat generic http_403 header as fallback-only and prefer payload.detail"
  );
  assert.equal(
    extractCloudErrorCode(
      { headers: new Headers({ "X-Oysterun-Error-Code": "http_403" }) },
      { detail: "Plain human-readable forbidden message" }
    ),
    "http_403",
    "extractCloudErrorCode should still fall back to http_403 when payload carries no machine code"
  );
  const derivedSuspended = deriveManagedTunnelRuntimeStatus({
    enabled: true,
    tunnelStatus: { revoked_code: "connectivity_route_suspended" },
  });
  assert.equal(derivedSuspended.status, "disabled");
  assert.equal(derivedSuspended.reason, "connectivity_route_suspended");
  assert.match(derivedSuspended.detail, /currently suspended/i);

  const tempHome = mkdtempSync(join(tmpdir(), "p849-uat11-suspend-"));
  const configDir = join(tempHome, ".oysterun");
  const browseRoot = join(tempHome, "browse");
  const logPath = join(tempHome, "host.log");
  const fakeFrpcPath = join(tempHome, "fake-frpc.sh");
  const DASH_PASS = "p849-uat11-dash-pass";
  mkdirSync(configDir, { recursive: true });
  mkdirSync(browseRoot, { recursive: true });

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

  // Cloud returns 403 {"detail": "connectivity_route_suspended"} WITH X-Oysterun-Error-Code: http_403 (exact --level host wire payload).
  let routeRequestCount = 0;
  const fakeCloud = createHttpServer((req, res) => {
    const u = new URL(req.url, "http://127.0.0.1");
    if (
      u.pathname === "/api/connectivity/host/route" ||
      u.pathname === "/api/connectivity/host/connector-credential"
    ) {
      routeRequestCount += 1;
      res.writeHead(403, {
        "Content-Type": "application/json",
        "X-Oysterun-Error-Code": "http_403",
      });
      res.end(JSON.stringify({ detail: "connectivity_route_suspended" }));
      return;
    }
    if (u.pathname === "/v1/account/host-binding") {
      res.writeHead(200, { "Content-Type": "application/json" });
      res.end(
        JSON.stringify({
          bound: true,
          host_id: "h-p849uat11host1",
          bound_provider: "apple",
          bound_email_display: "suspended@icloud.test",
          bound_user_id: "usr-suspended",
          claimed_at: "2026-12-20T03:00:00Z",
          remote_eligible: false,
          remote_ineligible_reason: "connectivity_route_suspended",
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
    const accountSessionToken = "p849-uat11-account-derived-session-token";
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
        host_id: "h-p849uat11host1",
        device_id: "h-p849uat11host1",
        device_token: "synthetic-uat11-token",
        host_credential: "synthetic-uat11-token",
        bound: true,
        bound_provider: "apple",
        bound_email_display: "suspended@icloud.test",
        bound_user_id: "usr-suspended",
        claimed_at: "2026-12-20T03:00:00Z",
      });
      const seededSessions = new DashboardSessionStore({ configDir });
      seededSessions.set(accountSessionToken, { username: "admin", source: "account" });
    });

    child = spawnIsolatedHost({
      tempHome,
      configDir,
      browseRoot,
      port,
      sitePort,
      backendUrl: cloudUrl,
      logPath,
      extraEnv: { OYSTERUN_FRPC_PATH: fakeFrpcPath },
    });
    await waitForHostReady(dash, sites, child, logPath);

    // Wait for Host's FrpAgent to receive 403 {"detail": "connectivity_route_suspended"} and execute Layer-3 teardown.
    const deadline = Date.now() + 10_000;
    let tornDown = false;
    while (Date.now() < deadline) {
      const health = await (await fetch(`${dash}/health`)).json();
      const cfg = withIsolatedConfigDir(configDir, () => readConfig());
      if (health.remote_state === "local_only" && health.remote_ready === false && cfg.managed_tunnel_enabled === false) {
        tornDown = true;
        break;
      }
      await new Promise((r) => setTimeout(r, 150));
    }
    assert.equal(tornDown, true, `Host must tear down Managed Tunnel to local_only on connectivity_route_suspended. Log:\n${readFileSync(logPath, "utf8")}`);
    assert.equal(routeRequestCount, 1, "FrpAgent must halt immediately with ZERO reconnect loop on connectivity_route_suspended");

    // Account-derived dashboard session MUST be revoked (401)!
    const acctRes = await fetch(`${dash}/sessions`, {
      headers: { Authorization: `Bearer ${accountSessionToken}` },
    });
    assert.equal(acctRes.status, 401, "account-derived Host dashboard session must be invalidated (401) on connectivity_route_suspended");

    // Local password login MUST still work (local access unbroken!).
    const localLogin = await fetch(`${dash}/auth/login`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ username: "admin", password: DASH_PASS }),
    });
    assert.equal(localLogin.status, 200, "local password login must stay functional after Host suspension");
    const { token: localToken } = await localLogin.json();
    const localSessions = await fetch(`${dash}/sessions`, {
      headers: { Authorization: `Bearer ${localToken}` },
    });
    assert.equal(localSessions.status, 200, "local dashboard session must stay 200 after Host suspension");
  } finally {
    await stopIsolatedHost(child);
    await new Promise((done) => fakeCloud.close(done));
    rmSync(tempHome, { recursive: true, force: true });
  }
});

test("T14 (Case 1 c-13/c-17): live Host teardown with open /sessions/collection/stream subscribers handles account_suspended, local unbind, cloud_sync_unbound, and send failure without blocking teardown", async () => {
  // Helper to open an authenticated WebSocket to /sessions/collection/stream and collect frames.
  const openCollectionStream = async (wsUrl, cookieHeader) => {
    const frames = [];
    const ws = new WsClient(wsUrl, { headers: { Cookie: cookieHeader } });
    await new Promise((resolveOpen, rejectOpen) => {
      const timer = setTimeout(() => rejectOpen(new Error("WebSocket open timeout")), 5000);
      ws.once("open", () => {
        clearTimeout(timer);
        resolveOpen();
      });
      ws.once("error", (err) => {
        clearTimeout(timer);
        rejectOpen(err);
      });
    });
    ws.on("message", (buf) => {
      try {
        frames.push(JSON.parse(String(buf)));
      } catch {
        // ignore non-JSON
      }
    });
    return { ws, frames };
  };

  const waitForFrame = async (frames, predicate, timeoutMs = 6000) => {
    const deadline = Date.now() + timeoutMs;
    while (Date.now() < deadline) {
      const match = frames.find(predicate);
      if (match) return match;
      await new Promise((r) => setTimeout(r, 40));
    }
    return null;
  };

  // Run one live isolated Host through (1) local unbind, (2) cloud_sync_unbound, (3) account_suspended
  // with active WebSocket subscribers (including an abruptly destroyed socket alongside a healthy subscriber).
  const DASH_PASS = "t14-live-teardown-pass";
  const runScenario = async ({ scenario, expectedCode, trigger }) => {
    const tempHome = mkdtempSync(join(tmpdir(), `oysterun-p849-t14-${scenario}-`));
    const configDir = join(tempHome, ".oysterun");
    const browseRoot = join(tempHome, "workspace");
    const logPath = join(tempHome, "host.log");
    const fakeFrpcPath = join(tempHome, "fake-frpc");
    mkdirSync(configDir, { recursive: true });
    mkdirSync(browseRoot, { recursive: true });
    writeFileSync(
      fakeFrpcPath,
      '#!/bin/sh\nif [ "$1" = "--version" ]; then echo "0.70.1"; exit 0; fi\nexec /bin/sleep 60\n',
      { mode: 0o755 }
    );

    let cloudBound = true;
    let routeSuspended = false;
    const fakeCloud = createHttpServer((req, res) => {
      const reqUrl = new URL(req.url || "/", "http://127.0.0.1");
      if (req.method === "POST" && reqUrl.pathname === "/api/connectivity/host/route") {
        if (routeSuspended) {
          res.writeHead(403, {
            "Content-Type": "application/json",
            "X-Oysterun-Error-Code": "http_403",
          });
          res.end(JSON.stringify({ detail: "account_suspended" }));
          return;
        }
        res.writeHead(200, { "Content-Type": "application/json" });
        res.end(
          JSON.stringify({
            route_id: "rt-t14",
            route_token: "abcdefghijklmnop",
            managed_hostname: "h-abcdefghijklmnop.tunnel.oysterun.com",
            site_hostname: "h-abcdefghijklmnop--sites.tunnel.oysterun.com",
            route_epoch: 1,
            status: "allocated",
          })
        );
        return;
      }
      if (req.method === "POST" && reqUrl.pathname === "/api/connectivity/host/connector-credential") {
        if (routeSuspended) {
          res.writeHead(403, { "Content-Type": "application/json" });
          res.end(JSON.stringify({ detail: "account_suspended" }));
          return;
        }
        // Return 503 during initial setup so frpc doesn't try connecting externally while route stays pending.
        res.writeHead(503, { "Content-Type": "application/json" });
        res.end(JSON.stringify({ detail: "relay_temporarily_unavailable" }));
        return;
      }
      if (req.method === "GET" && reqUrl.pathname === "/v1/account/host-binding") {
        res.writeHead(200, { "Content-Type": "application/json" });
        res.end(
          JSON.stringify(
            cloudBound
              ? {
                  bound: true,
                  host_id: "h-p849t14host001",
                  bound_provider: "apple",
                  bound_email_display: "t14@icloud.test",
                  bound_user_id: "usr-t14",
                  claimed_at: "2026-12-21T00:00:00Z",
                  remote_eligible: !routeSuspended,
                  remote_ineligible_reason: routeSuspended ? "account_suspended" : null,
                }
              : {
                  bound: false,
                  host_id: "h-p849t14host001",
                  bound_provider: null,
                  bound_email_display: null,
                  bound_user_id: null,
                  claimed_at: null,
                  remote_eligible: false,
                  remote_ineligible_reason: "account_required_for_managed_tunnel",
                }
          )
        );
        return;
      }
      if (req.method === "POST" && reqUrl.pathname === "/v1/account/unbind") {
        cloudBound = false;
        res.writeHead(200, { "Content-Type": "application/json" });
        res.end(JSON.stringify({ status: "unbound", host_id: "h-p849t14host001", was_bound: true }));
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
    const socketsToClose = [];
    try {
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
          host_id: "h-p849t14host001",
          device_id: "h-p849t14host001",
          device_token: "synthetic-t14-token",
          host_credential: "synthetic-t14-token",
          bound: true,
          bound_provider: "apple",
          bound_email_display: "t14@icloud.test",
          bound_user_id: "usr-t14",
          claimed_at: "2026-12-21T00:00:00Z",
        });
      });

      child = spawnIsolatedHost({
        tempHome,
        configDir,
        browseRoot,
        port,
        sitePort,
        backendUrl: cloudUrl,
        logPath,
        extraEnv: { OYSTERUN_FRPC_PATH: fakeFrpcPath },
      });
      await waitForHostReady(dash, sites, child, logPath);

      const loginRes = await fetch(`${dash}/auth/login`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ username: "admin", password: DASH_PASS }),
      });
      assert.equal(loginRes.status, 200);
      const setCookie = loginRes.headers.get("set-cookie") || "";
      const cookieHeader = setCookie.split(";")[0];
      const { token } = await loginRes.json();

      // Open two real /sessions/collection/stream subscribers: destroy the first abruptly to simulate
      // a broken/half-closed socket right before teardown while keeping the second healthy.
      const broken = await openCollectionStream(`ws://127.0.0.1:${port}/sessions/collection/stream`, cookieHeader);
      const healthy = await openCollectionStream(`ws://127.0.0.1:${port}/sessions/collection/stream`, cookieHeader);
      socketsToClose.push(broken.ws, healthy.ws);
      broken.ws._socket?.destroy();

      await trigger({
        dash,
        token,
        setCloudUnbound: () => {
          cloudBound = false;
        },
        setRouteSuspended: () => {
          routeSuspended = true;
        },
      });

      const revokedFrame = await waitForFrame(
        healthy.frames,
        (frame) => Array.isArray(frame?.change_kinds) && frame.change_kinds.includes("remote_revoked")
      );
      assert.ok(
        revokedFrame,
        `${scenario}: healthy /sessions/collection/stream subscriber must receive remote_revoked frame. Log:\n${readFileSync(logPath, "utf8")}`
      );
      assert.equal(
        revokedFrame.revocation_code,
        expectedCode,
        `${scenario}: expected revocation_code=${expectedCode}, got ${revokedFrame.revocation_code}`
      );

      // Verify full Host teardown completed cleanly (zero uncaught ReferenceError, local_only reached).
      const deadline = Date.now() + 8_000;
      let tornDown = false;
      while (Date.now() < deadline) {
        const health = await (await fetch(`${dash}/health`)).json();
        const cfg = withIsolatedConfigDir(configDir, () => readConfig());
        if (health.remote_state === "local_only" && health.remote_ready === false && cfg.managed_tunnel_enabled === false) {
          tornDown = true;
          break;
        }
        await new Promise((r) => setTimeout(r, 100));
      }
      assert.equal(
        tornDown,
        true,
        `${scenario}: teardownManagedTunnelRuntime must complete to local_only. Log:\n${readFileSync(logPath, "utf8")}`
      );
      const hostLog = readFileSync(logPath, "utf8");
      assert.doesNotMatch(hostLog, /ReferenceError|isRemoteRevocationErrorCode is not defined/);
    } finally {
      for (const ws of socketsToClose) {
        try { ws.terminate(); } catch {}
      }
      await stopIsolatedHost(child);
      await new Promise((done) => fakeCloud.close(done));
      rmSync(tempHome, { recursive: true, force: true });
    }
  };

  // (a) Local unbind
  await runScenario({
    scenario: "local-unbind",
    expectedCode: "account_required_for_managed_tunnel",
    trigger: async ({ dash, token }) => {
      const res = await fetch(`${dash}/dev/preferences/account/unbind`, {
        method: "POST",
        headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
        body: "{}",
      });
      assert.equal(res.status, 200);
    },
  });

  // (b) Cloud sync unbound (cloud_sync_unbound)
  await runScenario({
    scenario: "cloud-sync-unbound",
    expectedCode: "account_required_for_managed_tunnel",
    trigger: async ({ dash, token, setCloudUnbound }) => {
      setCloudUnbound();
      const res = await fetch(`${dash}/dev/preferences/account?sync=1`, {
        headers: { Authorization: `Bearer ${token}` },
      });
      assert.equal(res.status, 200);
    },
  });

  // (c) Account suspension via Cloud host-binding sync (remote_eligible=false, account_suspended)
  await runScenario({
    scenario: "account-suspended",
    expectedCode: "account_suspended",
    trigger: async ({ dash, token, setRouteSuspended }) => {
      setRouteSuspended();
      const res = await fetch(`${dash}/dev/preferences/account?sync=1`, {
        headers: { Authorization: `Bearer ${token}` },
      });
      assert.equal(res.status, 200);
    },
  });
});

test("P849/P850 c-16 T15: authoritative host-binding sync on stale remote_ready awaits teardown, preserves local-only privacy, CLI bind, Cloud unreachable & suspension fail-closed", async () => {
  // (A) Stale managed_tunnel_enabled=true unbound Host after enforced cutover (before heartbeat):
  //     1. GET /dev/preferences/account?sync=1 returns authoritative remote_eligible=false,
  //        remote_ineligible_reason="account_required_for_managed_tunnel", remote_ready=false,
  //        remote_state="local_only" AND awaits teardown before returning (no restart, same PID,
  //        password session intact).
  //     2. POST /setup/phone-pair/start issues 10-min single-use Account Binding QR (no URL/password).
  //     3. Binding completion dynamically re-activates Managed Tunnel on the same Host PID.
  //     4. Direct CLI POST /setup/phone-pair/start on a stale cut-off Host also awaits teardown
  //        first, returns bind_code/login_url/qr_payload without localhost return_url, and keeps
  //        the background poller alive.
  //     5. Suspended Host (host_abuse_suspended) fails closed with 403 on /setup/phone-pair/start
  //        after awaiting teardown, and reports remote_eligible=false on ?sync=1.
  //     6. Cloud unreachable on ?sync=1 returns remote_eligible=null + sync_error while preserving
  //        local binding summary.
  //     7. Never-registered Local only Host makes ZERO Cloud calls on ?sync=1 and reports
  //        remote_eligible=false, remote_ineligible_reason="host_not_registered".
  //     8. Unauthenticated GET /dev/preferences/account?sync=1 returns 401 with zero Cloud calls.

  const DASH_PASS = "p849-c16-t15-pass";
  const tempHome = mkdtempSync(join(tmpdir(), "oysterun-p849-c16-t15-"));
  const configDir = join(tempHome, ".oysterun");
  const browseRoot = join(tempHome, "workspace");
  mkdirSync(configDir, { recursive: true });
  mkdirSync(browseRoot, { recursive: true });
  const logPath = join(tempHome, "host.log");
  const fakeFrpcPath = join(tempHome, "fake-frpc.sh");
  writeFileSync(fakeFrpcPath, "#!/bin/sh\ntrap 'exit 0' TERM INT\nwhile true; do sleep 1; done\n", { mode: 0o755 });

  let cloudMode = "cutover_unbound"; // cutover_unbound | bound_eligible | host_suspended | cloud_503
  let bindStatus = "pending";
  let hostBindingRequests = 0;
  let bindCodeSeq = 0;
  const lastBindCodeBodies = [];

  const fakeCloud = createHttpServer(async (req, res) => {
    const reqUrl = new URL(req.url, "http://127.0.0.1");
    let raw = "";
    for await (const chunk of req) raw += chunk;
    if (req.method === "GET" && reqUrl.pathname === "/v1/account/host-binding") {
      hostBindingRequests += 1;
      if (cloudMode === "cloud_503") {
        res.writeHead(503, { "Content-Type": "application/json" });
        res.end(JSON.stringify({ detail: "cloud_temporarily_unavailable" }));
        return;
      }
      if (cloudMode === "bound_eligible") {
        res.writeHead(200, { "Content-Type": "application/json" });
        res.end(
          JSON.stringify({
            bound: true,
            host_id: "h-c16t15host0001",
            bound_provider: "apple",
            bound_email_display: "c16@icloud.test",
            bound_user_id: "usr-c16-owner",
            claimed_at: "2026-12-22T00:00:00Z",
            owner_changed_on_rebind: false,
            remote_eligible: true,
            remote_ineligible_reason: null,
            remote_revoked_at: null,
          })
        );
        return;
      }
      if (cloudMode === "host_suspended") {
        res.writeHead(200, { "Content-Type": "application/json" });
        res.end(
          JSON.stringify({
            bound: true,
            host_id: "h-c16t15host0001",
            bound_provider: "apple",
            bound_email_display: "c16@icloud.test",
            bound_user_id: "usr-c16-owner",
            claimed_at: "2026-12-22T00:00:00Z",
            owner_changed_on_rebind: false,
            remote_eligible: false,
            remote_ineligible_reason: "host_abuse_suspended",
            remote_revoked_at: "2026-12-22T01:00:00Z",
          })
        );
        return;
      }
      res.writeHead(200, { "Content-Type": "application/json" });
      res.end(
        JSON.stringify({
          bound: false,
          host_id: "h-c16t15host0001",
          bound_provider: null,
          bound_email_display: null,
          bound_user_id: null,
          claimed_at: null,
          owner_changed_on_rebind: false,
          remote_eligible: false,
          remote_ineligible_reason: "account_required_for_managed_tunnel",
          remote_revoked_at: null,
        })
      );
      return;
    }
    if (req.method === "POST" && reqUrl.pathname === "/v1/account/bind-code") {
      bindCodeSeq += 1;
      const body = raw ? JSON.parse(raw) : {};
      lastBindCodeBodies.push(body);
      const code = `bind-c16-t15-${bindCodeSeq}`;
      const expiresAt = new Date(Date.now() + 600_000).toISOString();
      res.writeHead(200, { "Content-Type": "application/json" });
      res.end(
        JSON.stringify({
          bind_code: code,
          host_id: "h-c16t15host0001",
          host_display_name: "C16 Test Host",
          expires_at: expiresAt,
          expires_in_seconds: 600,
          login_url: `https://oysterun.com/account/login?intent=bind&bind_code=${code}`,
          qr_payload: {
            type: "oysterun_account_bind",
            version: 1,
            bind_code: code,
            host_id: "h-c16t15host0001",
            host_display_name: "C16 Test Host",
            expires_at: expiresAt,
          },
        })
      );
      return;
    }
    if (req.method === "GET" && reqUrl.pathname === "/v1/account/bind-code/status") {
      res.writeHead(200, { "Content-Type": "application/json" });
      if (bindStatus === "bound") {
        res.end(
          JSON.stringify({
            status: "bound",
            host_id: "h-c16t15host0001",
            expires_at: new Date(Date.now() + 600_000).toISOString(),
            bound: true,
            bound_provider: "apple",
            bound_email_display: "c16@icloud.test",
            bound_user_id: "usr-c16-owner",
            claimed_at: "2026-12-22T02:00:00Z",
            owner_changed_on_rebind: false,
          })
        );
        return;
      }
      res.end(
        JSON.stringify({
          status: "pending",
          host_id: "h-c16t15host0001",
          expires_at: new Date(Date.now() + 600_000).toISOString(),
          bound: false,
        })
      );
      return;
    }
    if (req.method === "POST" && reqUrl.pathname === "/api/connectivity/host/route") {
      res.writeHead(200, { "Content-Type": "application/json" });
      res.end(
        JSON.stringify({
          route_id: "rt-c16-t15",
          route_token: "c16t15routetoken",
          managed_hostname: "h-c16t15host0001.tunnel.oysterun.com",
          site_hostname: "h-c16t15host0001--sites.tunnel.oysterun.com",
          route_epoch: 1,
          status: "allocated",
        })
      );
      return;
    }
    if (req.method === "POST" && reqUrl.pathname === "/api/connectivity/host/connector-credential") {
      res.writeHead(503, { "Content-Type": "application/json" });
      res.end(JSON.stringify({ detail: "relay_temporarily_unavailable" }));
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
    // Configure stale unbound Host with managed_tunnel_enabled=true (simulating pre-heartbeat post-cutover state).
    withIsolatedConfigDir(configDir, () => {
      writeConfig({
        port,
        site_port: sitePort,
        dashboard_user: "admin",
        dashboard_password_hash: hashDashboardPassword(DASH_PASS),
        default_browse_path: browseRoot,
        managed_tunnel_enabled: true,
        managed_tunnel_status: "ready",
        managed_endpoint: "https://h-c16t15host0001.tunnel.oysterun.com",
        tunnel_provider: "frp",
        backend_url: cloudUrl,
      });
      writeCloudIdentity({
        backend_url: cloudUrl,
        host_id: "h-c16t15host0001",
        device_id: "h-c16t15host0001",
        device_token: "synthetic-c16-t15-token",
        host_credential: "synthetic-c16-t15-token",
        bound: false,
      });
    });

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
        OYSTERUN_PHONE_PAIR_POLL_INTERVAL_MS: "200",
      },
    });
    await waitForHostReady(dash, sites, child, logPath);
    const initialPid = child.pid;
    assert.ok(Number.isInteger(initialPid) && initialPid > 0, "spawned Host must have a positive PID");

    // Wait for startup sync if any, then reset stale managed_tunnel_enabled=true to simulate
    // cutover happening AFTER Host booted and BEFORE the next 60s heartbeat.
    await new Promise((r) => setTimeout(r, 250));
    const loginRes = await fetch(`${dash}/auth/login`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ username: "admin", password: DASH_PASS }),
    });
    assert.equal(loginRes.status, 200);
    const { token: dashToken } = await loginRes.json();

    // (8) Unauthenticated GET /dev/preferences/account?sync=1 fails closed with 401 and zero Cloud calls.
    const countBeforeUnauth = hostBindingRequests;
    const unauthSync = await fetch(`${dash}/dev/preferences/account?sync=1`);
    assert.equal(unauthSync.status, 401, "unauthenticated ?sync=1 must return 401");
    assert.equal(hostBindingRequests, countBeforeUnauth, "unauthenticated ?sync=1 must make zero Cloud calls");

    // Re-seed stale managed_tunnel_enabled=true on disk (simulating cutover before next heartbeat).
    withIsolatedConfigDir(configDir, () => {
      writeConfig({
        managed_tunnel_enabled: true,
        managed_tunnel_status: "ready",
        managed_endpoint: "https://h-c16t15host0001.tunnel.oysterun.com",
      });
    });
    cloudMode = "cutover_unbound";

    // (1) GET /dev/preferences/account?sync=1 must return authoritative remote_eligible=false & remote_ready=false
    //     and MUST have awaited teardown BEFORE returning (immediate config downgrade, zero restart).
    const syncRes = await fetch(`${dash}/dev/preferences/account?sync=1`, {
      headers: { Authorization: `Bearer ${dashToken}` },
    });
    assert.equal(syncRes.status, 200);
    const syncBody = await syncRes.json();
    assert.equal(syncBody.account.bound, false);
    assert.equal(syncBody.remote_eligible, false, "sync=1 must report authoritative remote_eligible=false");
    assert.equal(
      syncBody.remote_ineligible_reason,
      "account_required_for_managed_tunnel",
      "sync=1 must report authoritative remote_ineligible_reason"
    );
    assert.equal(syncBody.remote_state, "local_only", "sync=1 must reflect awaited teardown to local_only");
    assert.equal(syncBody.remote_ready, false, "sync=1 must report remote_ready=false after awaited teardown");
    assert.equal(
      withIsolatedConfigDir(configDir, () => readConfig()).managed_tunnel_enabled,
      false,
      "teardown must already be persisted before sync=1 response returns"
    );
    assert.equal(child.exitCode, null, "Host process must stay alive (zero restart)");

    // (2) POST /setup/phone-pair/start immediately issues single-use 10-min Account Binding QR (no URL/password).
    const pairStartRes = await fetch(`${dash}/setup/phone-pair/start`, {
      method: "POST",
      headers: { Authorization: `Bearer ${dashToken}`, "Content-Type": "application/json" },
      body: "{}",
    });
    assert.equal(pairStartRes.status, 200);
    const pairStart = await pairStartRes.json();
    assert.equal(pairStart.qr_payload?.type, "oysterun_account_bind");
    assert.equal(pairStart.qr_payload?.version, 1);
    assert.equal(pairStart.expires_in_seconds, 600);
    assert.ok(pairStart.qr_svg_data_uri?.startsWith("data:image/svg+xml"), "must include Binding QR SVG");
    const qrSerialized = JSON.stringify(pairStart.qr_payload);
    assert.doesNotMatch(qrSerialized, /tunnel\.oysterun\.com|odh1|password/i, "Binding QR must not contain Tunnel URL, password, or odh1 login payload");

    // (3) Completing bind activates Managed Tunnel dynamically on the exact same PID (zero restart).
    cloudMode = "bound_eligible";
    bindStatus = "bound";
    const statusRes = await fetch(
      `${dash}/setup/phone-pair/status?bind_code=${encodeURIComponent(pairStart.bind_code)}`,
      { headers: { Authorization: `Bearer ${dashToken}` } }
    );
    assert.equal(statusRes.status, 200);
    const statusBody = await statusRes.json();
    assert.equal(statusBody.status, "bound");
    assert.equal(statusBody.bound, true);
    assert.equal(statusBody.pid, initialPid, "dynamic remote activation must keep exact same Host PID");
    assert.equal(
      withIsolatedConfigDir(configDir, () => readConfig()).managed_tunnel_enabled,
      true,
      "dynamic activation after bind must re-enable managed_tunnel_enabled"
    );

    // (4) Direct CLI POST /setup/phone-pair/start on a stale cut-off Host (no prior ?sync=1):
    //     must await teardown before issuing bind_code, omit localhost return_url, and keep background poller alive.
    cloudMode = "cutover_unbound";
    bindStatus = "pending";
    const serviceToken = readLocalServiceControlToken({ configDir }).token;
    const cliStartRes = await fetch(`${dash}/setup/phone-pair/start`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        [LOCAL_SERVICE_CONTROL_HEADER]: serviceToken,
      },
      body: JSON.stringify({ client_kind: "cli" }),
    });
    assert.equal(cliStartRes.status, 200);
    const cliStart = await cliStartRes.json();
    assert.ok(cliStart.bind_code, "CLI bind must return bind_code");
    assert.equal(lastBindCodeBodies.at(-1)?.return_url ?? null, null, "CLI bind must never emit localhost return_url");
    assert.equal(
      withIsolatedConfigDir(configDir, () => readConfig()).managed_tunnel_enabled,
      false,
      "direct /setup/phone-pair/start on stale cut-off Host must tear down stale remote config first"
    );

    // Confirm background poller was NOT killed by teardown: flipping Cloud bindStatus -> bound must auto-activate!
    cloudMode = "bound_eligible";
    bindStatus = "bound";
    const cliDeadline = Date.now() + 6_000;
    let cliActivated = false;
    while (Date.now() < cliDeadline) {
      if (withIsolatedConfigDir(configDir, () => readConfig()).managed_tunnel_enabled === true) {
        cliActivated = true;
        break;
      }
      await new Promise((r) => setTimeout(r, 100));
    }
    assert.equal(cliActivated, true, "background poller started after awaited teardown must stay alive and activate tunnel");

    // (5) Suspended Host (host_abuse_suspended) with active tunnel fails closed with 403 on /setup/phone-pair/start
    //     and tears down stale remote config cleanly.
    cloudMode = "host_suspended";
    const suspPairRes = await fetch(`${dash}/setup/phone-pair/start`, {
      method: "POST",
      headers: { Authorization: `Bearer ${dashToken}`, "Content-Type": "application/json" },
      body: "{}",
    });
    assert.equal(suspPairRes.status, 403, "suspended Host must fail closed with 403 on /setup/phone-pair/start");
    const suspPairBody = await suspPairRes.json();
    assert.equal(suspPairBody.error_code, "host_abuse_suspended");
    assert.equal(
      withIsolatedConfigDir(configDir, () => readConfig()).managed_tunnel_enabled,
      false,
      "suspended Host sync must tear down stale remote config"
    );

    // (6) Cloud unreachable on ?sync=1 returns remote_eligible=null + sync_error and preserves local binding summary.
    cloudMode = "bound_eligible";
    await fetch(`${dash}/dev/preferences/account?sync=1`, { headers: { Authorization: `Bearer ${dashToken}` } });
    cloudMode = "cloud_503";
    const downSyncRes = await fetch(`${dash}/dev/preferences/account?sync=1`, {
      headers: { Authorization: `Bearer ${dashToken}` },
    });
    assert.equal(downSyncRes.status, 200);
    const downSync = await downSyncRes.json();
    assert.equal(downSync.remote_eligible, null, "Cloud error must return remote_eligible=null (unknown)");
    assert.ok(downSync.sync_error?.code, "Cloud error must populate sync_error");
    assert.equal(downSync.account.bound, true, "Cloud error must preserve local binding summary");

    // (7) Never-registered Local only Host makes ZERO Cloud calls on ?sync=1.
    withIsolatedConfigDir(configDir, () => {
      writeConfig({
        managed_tunnel_enabled: false,
        managed_tunnel_status: "disabled",
        managed_endpoint: null,
        tunnel_provider: "none",
      });
      writeCloudIdentity({
        backend_url: cloudUrl,
        host_id: null,
        device_id: null,
        device_token: null,
        host_credential: null,
        bound: false,
      });
    });
    const reqsBeforeUnreg = hostBindingRequests;
    const unregSyncRes = await fetch(`${dash}/dev/preferences/account?sync=1`, {
      headers: { Authorization: `Bearer ${dashToken}` },
    });
    assert.equal(unregSyncRes.status, 200);
    const unregSync = await unregSyncRes.json();
    assert.equal(hostBindingRequests, reqsBeforeUnreg, "never-registered Local only Host must make ZERO Cloud calls on ?sync=1");
    assert.equal(unregSync.remote_eligible, false);
    assert.equal(unregSync.remote_ineligible_reason, "host_not_registered");
    assert.equal(unregSync.remote_ready, false);
    assert.equal(unregSync.remote_state, "local_only");
  } finally {
    await stopIsolatedHost(child);
    await new Promise((done) => fakeCloud.close(done));
    rmSync(tempHome, { recursive: true, force: true });
  }
});

test("P849/P850 c-16 review1 T16: malformed HTTP 200 (M1-M5) and missing/nonboolean remote_eligible (E1-E5) never wipe binding/epoch/sessions/runtime or authorize QR or direct bind_code", async () => {
  // Load real resolveStep2bQrAction from OysterunSetupSurface.tsx via TypeScript transpilation.
  const tsMod = await import("../dev/client/web-chat/node_modules/typescript/lib/typescript.js");
  const ts = tsMod.default || tsMod;
  const setupSrc = readFileSync(
    resolve(__dirname, "../dev/client/web-chat/src/oysterun/surfaces/setup/OysterunSetupSurface.tsx"),
    "utf8"
  );
  const ast = ts.createSourceFile("OysterunSetupSurface.tsx", setupSrc, ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX);
  const constNode = ast.statements.find(
    (s) => ts.isVariableStatement(s) && s.declarationList.declarations.some((d) => d.name.getText(ast) === "STEP2B_BIND_RESOLVABLE_INELIGIBLE_REASONS")
  );
  const fnNode = ast.statements.find((s) => ts.isFunctionDeclaration(s) && s.name?.text === "resolveStep2bQrAction");
  assert.ok(constNode && fnNode, "OysterunSetupSurface.tsx must define STEP2B_BIND_RESOLVABLE_INELIGIBLE_REASONS and resolveStep2bQrAction");
  const transpiled = ts.transpileModule(
    `${constNode.getText(ast)}\n${fnNode.getText(ast).replace(/^export\s+/, "")}\nexport { resolveStep2bQrAction };`,
    { compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.ESNext } }
  ).outputText;
  const { resolveStep2bQrAction } = await import(
    `data:text/javascript;base64,${Buffer.from(transpiled).toString("base64")}`
  );

  // Unit-level fail-closed validation on syncHostAccountBindingDetailed & refreshHostAccountBinding
  // (verifies owner_epoch, bound summary, and remote_eligible=null on catch/malformed/missing).
  {
    const unitCfgDir = mkdtempSync(join(tmpdir(), "oysterun-p849-t16-unit-"));
    const prevUnitCfgDir = process.env.OYSTERUN_CONFIG_DIR;
    process.env.OYSTERUN_CONFIG_DIR = unitCfgDir;
    try {
      writeConfig({ account_owner_epoch: 7, managed_tunnel_enabled: true });
      writeCloudIdentity({
        backend_url: "http://127.0.0.1:19999",
        host_id: "h-t16unit0000001",
        device_id: "h-t16unit0000001",
        device_token: "tok-t16-unit",
        host_credential: "tok-t16-unit",
        bound: true,
        bound_provider: "apple",
        bound_email_display: "alice@icloud.test",
        bound_user_id: "usr-t16-alice",
        claimed_at: "2026-12-22T00:00:00Z",
      });

      const malformedResponses = [
        () => new Response("", { status: 200, headers: { "Content-Type": "application/json" } }),
        () => new Response("<html><body>Bad Gateway</body></html>", { status: 200, headers: { "Content-Type": "text/html" } }),
        () => new Response("null", { status: 200, headers: { "Content-Type": "application/json" } }),
        () => new Response("[]", { status: 200, headers: { "Content-Type": "application/json" } }),
        () => new Response(JSON.stringify({ bound: true, remote_eligible: true }), { status: 200 }),
        () => new Response(JSON.stringify({ bound: true, bound_user_id: "usr-t16-alice", bound_provider: "apple", remote_eligible: "false" }), { status: 200 }),
        () => new Response(JSON.stringify({ bound: true, bound_user_id: "usr-t16-alice", bound_provider: "apple", remote_eligible: null }), { status: 200 }),
      ];

      for (const [idx, makeResp] of malformedResponses.entries()) {
        let unboundCalled = false;
        let ownerChangedCalled = false;
        let ineligibleCalled = false;
        const res = await refreshHostAccountBinding({
          fetchFn: async () => makeResp(),
          onUnbound: () => { unboundCalled = true; },
          onOwnerChanged: () => { ownerChangedCalled = true; },
          onRemoteIneligible: () => { ineligibleCalled = true; },
        });
        assert.equal(unboundCalled, false, `unit malformed #${idx}: must NOT trigger onUnbound`);
        assert.equal(ownerChangedCalled, false, `unit malformed #${idx}: must NOT trigger onOwnerChanged`);
        assert.equal(ineligibleCalled, false, `unit malformed #${idx}: must NOT trigger onRemoteIneligible`);
        assert.equal(res.sync_error?.code, "cloud_invalid_response", `unit malformed #${idx}: must report cloud_invalid_response`);
        assert.equal(res.remote_eligible, null, `unit malformed #${idx}: remote_eligible must be null (never fabricated)`);
        assert.equal(res.account.bound, true, `unit malformed #${idx}: must preserve bound=true`);
        assert.equal(readAccountBindingSummary().bound_user_id, "usr-t16-alice", `unit malformed #${idx}: must preserve bound_user_id`);
        assert.equal(readAccountOwnerEpoch(readConfig()), 7, `unit malformed #${idx}: must preserve account_owner_epoch`);
      }

      // Omitted remote_eligible under requireEligibility=true must reject BEFORE clearing binding/epoch.
      let unboundCalledOnMissing = false;
      const missingReq = await refreshHostAccountBinding({
        requireEligibility: true,
        fetchFn: async () => new Response(JSON.stringify({ bound: false, host_id: "h-t16unit0000001" }), { status: 200 }),
        onUnbound: () => { unboundCalledOnMissing = true; },
      });
      assert.equal(unboundCalledOnMissing, false, "requireEligibility=true + missing remote_eligible must NOT wipe/unbind");
      assert.equal(missingReq.sync_error?.code, "host_account_eligibility_unknown");
      assert.equal(missingReq.remote_eligible, null);
      assert.equal(readAccountBindingSummary().bound_user_id, "usr-t16-alice");
      assert.equal(readAccountOwnerEpoch(readConfig()), 7);
    } finally {
      if (prevUnitCfgDir === undefined) delete process.env.OYSTERUN_CONFIG_DIR;
      else process.env.OYSTERUN_CONFIG_DIR = prevUnitCfgDir;
      rmSync(unitCfgDir, { recursive: true, force: true });
    }
  }

  // Live isolated Host + fake Cloud across M1-M5, E1-E5, and C1-C4 controls.
  const DASH_PASS = "p849-c16-t16-pass";
  const tempHome = mkdtempSync(join(tmpdir(), "oysterun-p849-c16-t16-"));
  const configDir = join(tempHome, ".oysterun");
  const browseRoot = join(tempHome, "workspace");
  mkdirSync(configDir, { recursive: true });
  mkdirSync(browseRoot, { recursive: true });
  const logPath = join(tempHome, "host.log");
  const fakeFrpcPath = join(tempHome, "fake-frpc.sh");
  writeFileSync(fakeFrpcPath, "#!/bin/sh\ntrap 'exit 0' TERM INT\nwhile true; do sleep 1; done\n", { mode: 0o755 });

  let injectedBindingHandler = (_req, res) => {
    res.writeHead(200, { "Content-Type": "application/json" });
    res.end(
      JSON.stringify({
        bound: true,
        host_id: "h-c16t16host0001",
        bound_provider: "apple",
        bound_email_display: "alice@icloud.test",
        bound_user_id: "usr-probe-alice",
        claimed_at: "2026-12-22T00:00:00Z",
        owner_changed_on_rebind: false,
        remote_eligible: true,
        remote_ineligible_reason: null,
        remote_revoked_at: null,
      })
    );
  };
  let bindCodeCalls = 0;

  const fakeCloud = createHttpServer((req, res) => {
    const u = new URL(req.url, "http://127.0.0.1");
    if (req.method === "GET" && u.pathname === "/v1/account/host-binding") {
      return injectedBindingHandler(req, res);
    }
    if (req.method === "POST" && u.pathname === "/v1/account/bind-code") {
      bindCodeCalls += 1;
      const code = `bind-t16-${bindCodeCalls}`;
      const expiresAt = new Date(Date.now() + 600_000).toISOString();
      res.writeHead(200, { "Content-Type": "application/json" });
      res.end(
        JSON.stringify({
          bind_code: code,
          host_id: "h-c16t16host0001",
          host_display_name: "T16 Host",
          expires_at: expiresAt,
          expires_in_seconds: 600,
          login_url: `https://oysterun.com/account/login?intent=bind&bind_code=${code}`,
          qr_payload: {
            type: "oysterun_account_bind",
            version: 1,
            bind_code: code,
            host_id: "h-c16t16host0001",
            host_display_name: "T16 Host",
            expires_at: expiresAt,
          },
        })
      );
      return;
    }
    if (req.method === "POST" && u.pathname === "/api/connectivity/host/route") {
      res.writeHead(200, { "Content-Type": "application/json" });
      res.end(
        JSON.stringify({
          route_id: "rt-t16",
          route_token: "t16routetoken001",
          managed_hostname: "h-c16t16host0001.tunnel.oysterun.com",
          site_hostname: "h-c16t16host0001--sites.tunnel.oysterun.com",
          route_epoch: 1,
          status: "allocated",
        })
      );
      return;
    }
    if (req.method === "POST" && u.pathname === "/api/connectivity/host/connector-credential") {
      res.writeHead(503, { "Content-Type": "application/json" });
      res.end(JSON.stringify({ detail: "relay_temporarily_unavailable" }));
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

  const seedHostState = ({ bound, managedEnabled, ownerEpoch = 3 }) => {
    withIsolatedConfigDir(configDir, () => {
      writeConfig({
        port,
        site_port: sitePort,
        dashboard_user: "admin",
        dashboard_password_hash: hashDashboardPassword(DASH_PASS),
        default_browse_path: browseRoot,
        account_owner_epoch: ownerEpoch,
        managed_tunnel_enabled: managedEnabled,
        managed_tunnel_status: managedEnabled ? "ready" : "disabled",
        managed_endpoint: managedEnabled ? "https://h-c16t16host0001.tunnel.oysterun.com" : null,
        tunnel_provider: managedEnabled ? "frp" : "none",
        backend_url: cloudUrl,
      });
      writeCloudIdentity({
        backend_url: cloudUrl,
        host_id: "h-c16t16host0001",
        device_id: "h-c16t16host0001",
        device_token: "synthetic-c16-t16-token",
        host_credential: "synthetic-c16-t16-token",
        ...(bound
          ? {
              bound: true,
              bound_provider: "apple",
              bound_email_display: "alice@icloud.test",
              bound_user_id: "usr-probe-alice",
              claimed_at: "2026-12-22T00:00:00Z",
            }
          : {
              bound: false,
              bound_provider: null,
              bound_email_display: null,
              bound_user_id: null,
              claimed_at: null,
            }),
      });
    });
  };

  try {
    seedHostState({ bound: true, managedEnabled: true, ownerEpoch: 3 });
    child = spawnIsolatedHost({
      tempHome,
      configDir,
      browseRoot,
      port,
      sitePort,
      backendUrl: cloudUrl,
      logPath,
      extraEnv: { OYSTERUN_FRPC_PATH: fakeFrpcPath },
    });
    await waitForHostReady(dash, sites, child, logPath);
    await new Promise((r) => setTimeout(r, 250));

    const loginRes = await fetch(`${dash}/auth/login`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ username: "admin", password: DASH_PASS }),
    });
    assert.equal(loginRes.status, 200);
    const { token: dashToken } = await loginRes.json();
    const authHeaders = { Authorization: `Bearer ${dashToken}` };

    const checkIndeterminate = async ({
      id,
      bound,
      managedEnabled,
      handler,
      expectedPlainSyncErrorCode,
      expectedStrictSyncErrorCode,
      testDirectPairStart,
    }) => {
      seedHostState({ bound, managedEnabled, ownerEpoch: 3 });
      injectedBindingHandler = handler;
      const callsBefore = bindCodeCalls;

      // 1. Plain ?sync=1 (shared with Host Preferences / P699 D1)
      const plainRes = await fetch(`${dash}/dev/preferences/account?sync=1`, { headers: authHeaders });
      assert.equal(plainRes.status, 200, `${id}: plain ?sync=1 must return HTTP 200`);
      const plainBody = await plainRes.json();
      assert.equal(plainBody.remote_eligible, null, `${id}: plain ?sync=1 remote_eligible must be null (never fabricated)`);
      if (expectedPlainSyncErrorCode) {
        assert.equal(plainBody.sync_error?.code, expectedPlainSyncErrorCode, `${id}: plain ?sync=1 must report ${expectedPlainSyncErrorCode}`);
      }
      assert.equal(resolveStep2bQrAction(plainBody).action, "error", `${id}: Step 2B decision on plain ?sync=1 must fail closed (no QR)`);

      // Verify state preservation after plain ?sync=1
      assert.equal(withIsolatedConfigDir(configDir, () => readAccountBindingSummary().bound), bound, `${id}: plain ?sync=1 must preserve bound=${bound}`);
      if (bound) {
        assert.equal(withIsolatedConfigDir(configDir, () => readAccountBindingSummary().bound_user_id), "usr-probe-alice", `${id}: must preserve bound_user_id`);
      }
      assert.equal(withIsolatedConfigDir(configDir, () => readAccountOwnerEpoch(readConfig())), 3, `${id}: must preserve owner_epoch=3`);
      assert.equal(withIsolatedConfigDir(configDir, () => readConfig().managed_tunnel_enabled), managedEnabled, `${id}: must preserve managed_tunnel_enabled=${managedEnabled}`);

      // 2. Strict Step 2B ?sync=1&require_eligibility=1
      const strictRes = await fetch(`${dash}/dev/preferences/account?sync=1&require_eligibility=1`, { headers: authHeaders });
      assert.equal(strictRes.status, 200, `${id}: strict ?sync=1&require_eligibility=1 must return HTTP 200`);
      const strictBody = await strictRes.json();
      assert.equal(strictBody.remote_eligible, null, `${id}: strict sync remote_eligible must be null`);
      assert.equal(strictBody.sync_error?.code, expectedStrictSyncErrorCode, `${id}: strict sync must report ${expectedStrictSyncErrorCode}`);
      assert.equal(resolveStep2bQrAction(strictBody).action, "error", `${id}: Step 2B decision on strict sync must fail closed (no QR)`);
      assert.equal(withIsolatedConfigDir(configDir, () => readAccountBindingSummary().bound), bound, `${id}: strict sync must preserve bound=${bound}`);
      assert.equal(withIsolatedConfigDir(configDir, () => readConfig().managed_tunnel_enabled), managedEnabled, `${id}: strict sync must preserve managed_tunnel_enabled=${managedEnabled}`);
      assert.equal((await fetch(`${dash}/auth/status`, { headers: authHeaders })).status, 200, `${id}: active dashboard session must remain valid`);

      // 3. Direct POST /setup/phone-pair/start on affected active-tunnel paths
      if (testDirectPairStart) {
        const pairRes = await fetch(`${dash}/setup/phone-pair/start`, {
          method: "POST",
          headers: { ...authHeaders, "Content-Type": "application/json" },
          body: "{}",
        });
        assert.equal(pairRes.status, 502, `${id}: direct /setup/phone-pair/start must fail closed with 502`);
        const pairBody = await pairRes.json();
        assert.equal(pairBody.error_code, expectedStrictSyncErrorCode, `${id}: direct pair-start must report ${expectedStrictSyncErrorCode}`);
        assert.equal(bindCodeCalls, callsBefore, `${id}: direct pair-start must NOT issue any bind_code`);
        assert.equal(withIsolatedConfigDir(configDir, () => readAccountBindingSummary().bound), bound, `${id}: direct pair-start must preserve bound=${bound}`);
        assert.equal(withIsolatedConfigDir(configDir, () => readConfig().managed_tunnel_enabled), managedEnabled, `${id}: direct pair-start must preserve managed_tunnel_enabled=${managedEnabled}`);
      }
    };

    // M1: Bound + HTTP 200 empty body ""
    await checkIndeterminate({
      id: "M1_bound_http200_empty",
      bound: true,
      managedEnabled: true,
      handler: (_req, res) => { res.writeHead(200, { "Content-Type": "application/json" }); res.end(""); },
      expectedPlainSyncErrorCode: "cloud_invalid_response",
      expectedStrictSyncErrorCode: "cloud_invalid_response",
      testDirectPairStart: true,
    });

    // M2: Bound + HTTP 200 HTML proxy page
    await checkIndeterminate({
      id: "M2_bound_http200_html",
      bound: true,
      managedEnabled: true,
      handler: (_req, res) => { res.writeHead(200, { "Content-Type": "text/html" }); res.end("<html><body>Proxy Error</body></html>"); },
      expectedPlainSyncErrorCode: "cloud_invalid_response",
      expectedStrictSyncErrorCode: "cloud_invalid_response",
      testDirectPairStart: true,
    });

    // M3: Unbound local_only + HTTP 200 empty body ""
    await checkIndeterminate({
      id: "M3_unbound_local_http200_empty",
      bound: false,
      managedEnabled: false,
      handler: (_req, res) => { res.writeHead(200, { "Content-Type": "application/json" }); res.end(""); },
      expectedPlainSyncErrorCode: "cloud_invalid_response",
      expectedStrictSyncErrorCode: "cloud_invalid_response",
      testDirectPairStart: false,
    });

    // M4: Unbound stale + HTTP 200 HTML proxy page
    await checkIndeterminate({
      id: "M4_unbound_stale_http200_html",
      bound: false,
      managedEnabled: true,
      handler: (_req, res) => { res.writeHead(200, { "Content-Type": "text/html" }); res.end("<html><body>Maintenance</body></html>"); },
      expectedPlainSyncErrorCode: "cloud_invalid_response",
      expectedStrictSyncErrorCode: "cloud_invalid_response",
      testDirectPairStart: true,
    });

    // M5: Bound + HTTP 200 { bound: true, remote_eligible: true } missing bound_user_id/bound_provider
    await checkIndeterminate({
      id: "M5_bound_incomplete_bound_true",
      bound: true,
      managedEnabled: true,
      handler: (_req, res) => {
        res.writeHead(200, { "Content-Type": "application/json" });
        res.end(JSON.stringify({ bound: true, remote_eligible: true }));
      },
      expectedPlainSyncErrorCode: "cloud_invalid_response",
      expectedStrictSyncErrorCode: "cloud_invalid_response",
      testDirectPairStart: true,
    });

    // E1: Bound + HTTP 200 { bound: true, bound_user_id, bound_provider } omitting remote_eligible
    await checkIndeterminate({
      id: "E1_bound_missing_remote_eligible",
      bound: true,
      managedEnabled: true,
      handler: (_req, res) => {
        res.writeHead(200, { "Content-Type": "application/json" });
        res.end(
          JSON.stringify({
            bound: true,
            host_id: "h-c16t16host0001",
            bound_provider: "apple",
            bound_email_display: "alice@icloud.test",
            bound_user_id: "usr-probe-alice",
            claimed_at: "2026-12-22T00:00:00Z",
          })
        );
      },
      expectedPlainSyncErrorCode: null,
      expectedStrictSyncErrorCode: "host_account_eligibility_unknown",
      testDirectPairStart: true,
    });

    // E2: Bound + HTTP 200 non-boolean remote_eligible="false"
    await checkIndeterminate({
      id: "E2_bound_string_false_remote_eligible",
      bound: true,
      managedEnabled: true,
      handler: (_req, res) => {
        res.writeHead(200, { "Content-Type": "application/json" });
        res.end(
          JSON.stringify({
            bound: true,
            host_id: "h-c16t16host0001",
            bound_provider: "apple",
            bound_email_display: "alice@icloud.test",
            bound_user_id: "usr-probe-alice",
            claimed_at: "2026-12-22T00:00:00Z",
            remote_eligible: "false",
          })
        );
      },
      expectedPlainSyncErrorCode: "cloud_invalid_response",
      expectedStrictSyncErrorCode: "cloud_invalid_response",
      testDirectPairStart: true,
    });

    // E3: Unbound stale + HTTP 200 { bound: false } omitting remote_eligible
    await checkIndeterminate({
      id: "E3_unbound_stale_missing_remote_eligible",
      bound: false,
      managedEnabled: true,
      handler: (_req, res) => {
        res.writeHead(200, { "Content-Type": "application/json" });
        res.end(JSON.stringify({ bound: false, host_id: "h-c16t16host0001" }));
      },
      expectedPlainSyncErrorCode: null,
      expectedStrictSyncErrorCode: "host_account_eligibility_unknown",
      testDirectPairStart: true,
    });

    // E4: Unbound local_only + HTTP 200 { bound: false } omitting remote_eligible
    await checkIndeterminate({
      id: "E4_unbound_local_missing_remote_eligible",
      bound: false,
      managedEnabled: false,
      handler: (_req, res) => {
        res.writeHead(200, { "Content-Type": "application/json" });
        res.end(JSON.stringify({ bound: false, host_id: "h-c16t16host0001" }));
      },
      expectedPlainSyncErrorCode: null,
      expectedStrictSyncErrorCode: "host_account_eligibility_unknown",
      testDirectPairStart: false,
    });

    // E5: Bound + HTTP 200 { bound: false } omitting remote_eligible under strict require_eligibility=1
    //     must NOT wipe prior binding/epoch/runtime during Step 2B or direct pair-start.
    {
      seedHostState({ bound: true, managedEnabled: true, ownerEpoch: 3 });
      injectedBindingHandler = (_req, res) => {
        res.writeHead(200, { "Content-Type": "application/json" });
        res.end(JSON.stringify({ bound: false, host_id: "h-c16t16host0001" }));
      };
      const callsBefore = bindCodeCalls;
      const strictRes = await fetch(`${dash}/dev/preferences/account?sync=1&require_eligibility=1`, { headers: authHeaders });
      const strictBody = await strictRes.json();
      assert.equal(strictBody.sync_error?.code, "host_account_eligibility_unknown");
      assert.equal(strictBody.remote_eligible, null);
      assert.equal(resolveStep2bQrAction(strictBody).action, "error");
      assert.equal(withIsolatedConfigDir(configDir, () => readAccountBindingSummary().bound_user_id), "usr-probe-alice");
      assert.equal(withIsolatedConfigDir(configDir, () => readAccountOwnerEpoch(readConfig())), 3);
      assert.equal(withIsolatedConfigDir(configDir, () => readConfig().managed_tunnel_enabled), true);
      const pairRes = await fetch(`${dash}/setup/phone-pair/start`, {
        method: "POST",
        headers: { ...authHeaders, "Content-Type": "application/json" },
        body: "{}",
      });
      assert.equal(pairRes.status, 502);
      assert.equal(bindCodeCalls, callsBefore);
    }

    // Positive controls C2 (cutover teardown + bind_code) & C3 (host_abuse_suspended teardown + 403)
    {
      seedHostState({ bound: false, managedEnabled: true, ownerEpoch: 3 });
      injectedBindingHandler = (_req, res) => {
        res.writeHead(200, { "Content-Type": "application/json" });
        res.end(
          JSON.stringify({
            bound: false,
            host_id: "h-c16t16host0001",
            remote_eligible: false,
            remote_ineligible_reason: "account_required_for_managed_tunnel",
          })
        );
      };
      const c2Sync = await (await fetch(`${dash}/dev/preferences/account?sync=1&require_eligibility=1`, { headers: authHeaders })).json();
      assert.equal(c2Sync.remote_eligible, false);
      assert.equal(c2Sync.sync_error, undefined);
      assert.equal(withIsolatedConfigDir(configDir, () => readConfig().managed_tunnel_enabled), false);
      assert.equal(resolveStep2bQrAction(c2Sync).action, "bind_qr");

      seedHostState({ bound: true, managedEnabled: true, ownerEpoch: 3 });
      injectedBindingHandler = (_req, res) => {
        res.writeHead(200, { "Content-Type": "application/json" });
        res.end(
          JSON.stringify({
            bound: true,
            host_id: "h-c16t16host0001",
            bound_provider: "apple",
            bound_email_display: "alice@icloud.test",
            bound_user_id: "usr-probe-alice",
            claimed_at: "2026-12-22T00:00:00Z",
            remote_eligible: false,
            remote_ineligible_reason: "host_abuse_suspended",
          })
        );
      };
      const c3Sync = await (await fetch(`${dash}/dev/preferences/account?sync=1&require_eligibility=1`, { headers: authHeaders })).json();
      assert.equal(c3Sync.remote_eligible, false);
      assert.equal(c3Sync.remote_ineligible_reason, "host_abuse_suspended");
      assert.equal(withIsolatedConfigDir(configDir, () => readConfig().managed_tunnel_enabled), false);
      assert.equal(withIsolatedConfigDir(configDir, () => readAccountBindingSummary().bound), true);
      assert.equal(resolveStep2bQrAction(c3Sync).action, "error");
    }
  } finally {
    await stopIsolatedHost(child);
    await new Promise((done) => fakeCloud.close(done));
    rmSync(tempHome, { recursive: true, force: true });
  }
});
