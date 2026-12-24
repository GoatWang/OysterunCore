// P452: the production-isolation guard runs before any Host module is imported.
import "./production-isolation-test-guard.mjs";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { chmodSync, closeSync, mkdirSync, mkdtempSync, openSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createServer as createHttpServer } from "node:http";
import { createServer as createNetServer } from "node:net";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { deriveManagedTunnelRuntimeStatus } from "./connectivity/managed-tunnel-runtime-status.mjs";
import { readConfig, writeAccountBindingSummary, writeCloudIdentity, writeConfig } from "./config.mjs";
import { hashDashboardPassword } from "./dashboard-password.mjs";
import { ProviderModelRefreshRunner } from "./provider-model-refresh-runner.mjs";
import { loadProviderModelCatalogState } from "./provider-model-params.mjs";
import { initializeFirstSetupProviderModels } from "./setup-provider-model-defaults.mjs";
import { ProviderAuthManager } from "./provider-auth.mjs";
import {
  formatProviderDiscoveryUserError,
  stripProcessCleanupDiagnostics,
} from "./provider-discovery-presentation.mjs";

function makeTempDir(t, prefix) {
  const dir = mkdtempSync(join(tmpdir(), prefix));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  return dir;
}

test("Item 1: deriveManagedTunnelRuntimeStatus distinguishes intentional Off, Connecting, Ready, Denied, and Suspended", () => {
  const intentionalOff = deriveManagedTunnelRuntimeStatus({
    enabled: false,
    persistedStatus: "disabled",
    persistedEndpoint: "https://h-demo0000000001.tunnel.oysterun.com",
    tunnelStatus: null,
    lastRevocationReason: null,
  });
  assert.equal(intentionalOff.status, "disabled");
  assert.equal(intentionalOff.reason, "managed_tunnel_disabled");

  for (const suspensionCode of [
    "account_suspended",
    "host_abuse_suspended",
    "connectivity_route_suspended",
  ]) {
    const suspended = deriveManagedTunnelRuntimeStatus({
      enabled: false,
      persistedStatus: "disabled",
      persistedEndpoint: "https://h-demo0000000001.tunnel.oysterun.com",
      tunnelStatus: null,
      lastRevocationReason: suspensionCode,
    });
    assert.equal(suspended.status, "disabled");
    assert.equal(suspended.reason, suspensionCode);
    assert.match(suspended.detail, /suspended/i);
  }

  const connecting = deriveManagedTunnelRuntimeStatus({
    enabled: true,
    persistedStatus: "pending",
    persistedEndpoint: null,
    tunnelStatus: { alive: false },
  });
  assert.equal(connecting.status, "pending");

  const ready = deriveManagedTunnelRuntimeStatus({
    enabled: true,
    persistedStatus: "ready",
    persistedEndpoint: "https://h-demo0000000001.tunnel.oysterun.com",
    tunnelStatus: {
      alive: true,
      public_url: "https://h-demo0000000001.tunnel.oysterun.com",
      route_status: "healthy",
      credential_state: "valid",
    },
  });
  assert.equal(ready.status, "ready");

  const denied = deriveManagedTunnelRuntimeStatus({
    enabled: false,
    persistedStatus: "denied",
    persistedEndpoint: null,
    tunnelStatus: null,
  });
  assert.equal(denied.status, "denied");
});

test("Item 1: explicit managed_tunnel_enabled=false persists across Host restart/reboot even when managed_endpoint and account binding remain", (t) => {
  const dir = makeTempDir(t, "r1219-remote-persist-");
  const prevConfigDir = process.env.OYSTERUN_CONFIG_DIR;
  process.env.OYSTERUN_CONFIG_DIR = dir;
  t.after(() => {
    if (prevConfigDir === undefined) delete process.env.OYSTERUN_CONFIG_DIR;
    else process.env.OYSTERUN_CONFIG_DIR = prevConfigDir;
  });

  writeConfig({
    managed_endpoint: "https://h-persist0000001.tunnel.oysterun.com",
    managed_tunnel_enabled: true,
    managed_tunnel_status: "ready",
  });
  assert.equal(readConfig().managed_tunnel_enabled, true);

  // Simulate owner toggling Remote Access Off (persists false while retaining endpoint).
  writeConfig({
    managed_tunnel_enabled: false,
    managed_tunnel_status: "disabled",
  });
  const reloaded = readConfig();
  assert.equal(reloaded.managed_tunnel_enabled, false);
  assert.equal(reloaded.managed_tunnel_status, "disabled");
  assert.equal(reloaded.managed_endpoint, "https://h-persist0000001.tunnel.oysterun.com");
});

test("Item 2: all 5 providers keep process cleanup diagnostics in Host logs only, preserve unknown as unknown, and never fail or pollute user reasons", async (t) => {
  const dir = makeTempDir(t, "r1219-five-providers-");
  const providers = ["claude", "codex", "xai", "agy", "opencode"];
  const unknownCleanup = {
    status: "unknown",
    proof_scope: "anchored_process_group_only",
    reason: "detached_descendants_unprovable",
    survivor_count: null,
  };
  const warnings = [];
  const config = {
    claude_command: "/fixture/claude",
    codex_command: "/fixture/codex",
    grok_command: "/fixture/grok",
    agy_command: "/fixture/agy",
    opencode_command: "/fixture/opencode",
  };
  const makeSuccess = (id) => async () => ({
    models: [{ id: `${id}-model-1`, isDefault: true, defaultReasoningEffort: null }],
    runner_available: true,
    claude_cli_available: true,
    acp_config_discovery_supported: true,
    command_available: true,
    app_server_discovery_supported: true,
    acp_model_state_supported: true,
    process_cleanup: unknownCleanup,
  });

  const runner = new ProviderModelRefreshRunner({
    configDir: dir,
    readConfigFn: () => config,
    isProviderCommandAvailableFn: () => true,
    getConfiguredProviderCommandFn: (_, id) => config[id === "xai" ? "grok_command" : `${id}_command`],
    discoverClaudeAcpProviderModelsFn: makeSuccess("claude"),
    discoverCodexProviderModelsFn: makeSuccess("codex"),
    discoverGrokProviderModelsFn: makeSuccess("xai"),
    discoverAgyProviderModelsFn: makeSuccess("agy"),
    discoverOpencodeProviderModelsFn: makeSuccess("opencode"),
    logger: { warn: (line) => warnings.push(line) },
  });
  t.after(() => runner.stop());

  for (const id of providers) {
    const res = await runner.refreshProvider(id, { source: "manual" });
    assert.equal(res.providers[0].status, "success", `${id} must stay success despite unknown cleanup`);
    assert.equal(res.providers[0].process_cleanup.status, "unknown", `${id} preserves unknown as unknown`);
    assert.equal(res.providers[0].error, null);
    const state = loadProviderModelCatalogState(id, { configDir: dir });
    assert.equal(state.status.last_attempt_status, "success");
    assert.equal(state.status.process_cleanup.status, "unknown");
    assert.equal(state.status.last_attempt_reason, null, `${id} user-facing reason must stay null on success`);
    assert.ok(
      warnings.some((line) =>
        line.includes(`${id} model discovery process cleanup unknown: owned descendant absence is not confirmed`)
      ),
      `${id} Host log must still record cleanup diagnostic`
    );
  }

  const opLogs = readFileSync(join(dir, "operation_logs/provider_model_refresh.jsonl"), "utf8")
    .trim()
    .split("\n")
    .map(JSON.parse);
  assert.equal(opLogs.length, 5);
  for (const row of opLogs) {
    assert.equal(row.status, "success");
    assert.equal(row.process_cleanup.status, "unknown");
  }
});

test("Item 2: all 5 providers translate real failures into plain actionable reasons without leaking cleanup diagnostics", async (t) => {
  const dir = makeTempDir(t, "r1219-five-providers-err-");
  const unknownCleanup = {
    status: "unknown",
    proof_scope: "anchored_process_group_only",
    reason: "detached_descendants_unprovable",
    survivor_count: null,
  };
  const makeError = (code, message) => async () => {
    const err = new Error(message);
    err.code = code;
    err.details = { process_cleanup: unknownCleanup };
    throw err;
  };
  const runner = new ProviderModelRefreshRunner({
    configDir: dir,
    readConfigFn: () => ({
      claude_command: "/fixture/claude",
      codex_command: "/fixture/codex",
      grok_command: "/fixture/grok",
      agy_command: "/fixture/agy",
      opencode_command: "/fixture/opencode",
    }),
    isProviderCommandAvailableFn: () => true,
    discoverClaudeAcpProviderModelsFn: makeError(
      "claude_acp_exited",
      "ACP exited with code 1. Process cleanup unknown: owned descendant absence is not confirmed"
    ),
    discoverCodexProviderModelsFn: makeError(
      "codex_discovery_timeout",
      "Codex app-server timed out; detached_descendants_unprovable"
    ),
    discoverGrokProviderModelsFn: makeError(
      "grok_authentication_required",
      "Unauthorized 401; model_discovery_cleanup_failed"
    ),
    discoverAgyProviderModelsFn: makeError(
      "agy_acp_exited",
      "ACP exited unexpectedly (code 2). Model discovery cleanup cannot prove complete descendant absence"
    ),
    discoverOpencodeProviderModelsFn: makeError(
      "opencode_authentication_required",
      "OpenCode is not signed in to any provider. Run opencode auth login in a terminal."
    ),
    logger: { warn() {} },
  });
  t.after(() => runner.stop());

  for (const id of ["claude", "codex", "xai", "agy", "opencode"]) {
    const res = await runner.refreshProvider(id, { source: "manual" });
    assert.equal(res.providers[0].status, "error");
    assert.equal(res.providers[0].process_cleanup.status, "unknown");
    const state = loadProviderModelCatalogState(id, { configDir: dir });
    assert.equal(state.status.last_attempt_status, "error");
    assert.ok(state.status.last_attempt_reason, `${id} must have plain user reason`);
    assert.doesNotMatch(
      state.status.last_attempt_reason,
      /Process cleanup|owned descendant|detached_descendants_unprovable|model_discovery_cleanup_failed|ACP exited/i,
      `${id} user reason must not leak raw ACP or cleanup diagnostics`
    );
    assert.doesNotMatch(
      res.providers[0].error,
      /Process cleanup|owned descendant|detached_descendants_unprovable|model_discovery_cleanup_failed/i
    );
  }

  assert.equal(
    stripProcessCleanupDiagnostics("Process cleanup unknown: owned descendant absence is not confirmed"),
    ""
  );
  assert.match(
    formatProviderDiscoveryUserError("claude", { code: "claude_auth_required", message: "not logged in" }),
    /claude \/login/i
  );
});

test("Item 2: first-setup provider model initialization keeps cleanup diagnostics off setup console", async (t) => {
  const dir = makeTempDir(t, "r1219-setup-quiet-");
  const originalConsoleWarn = console.warn;
  const consoleWarnings = [];
  console.warn = (...args) => consoleWarnings.push(args.join(" "));
  t.after(() => {
    console.warn = originalConsoleWarn;
  });

  const fakeCmd = join(dir, "fake-claude");
  writeFileSync(fakeCmd, "#!/bin/sh\nexit 0\n", { mode: 0o755 });

  // First-setup failure formats actionable plain error without cleanup noise.
  await assert.rejects(
    initializeFirstSetupProviderModels({
      configDir: dir,
      config: { claude_command: fakeCmd },
      refreshProvider: async () => ({
        providers: [
          {
            provider: "claude",
            status: "error",
            error: "ACP exited with code 1. Process cleanup unknown: owned descendant absence is not confirmed",
            model_count: 0,
          },
        ],
        params: { provider_models: {} },
      }),
    }),
    (err) => {
      assert.match(err.message, /no fallback model was selected/);
      assert.doesNotMatch(err.message, /Process cleanup|owned descendant|ACP exited/i);
      return true;
    }
  );
  assert.deepEqual(consoleWarnings, []);
});

test("Item 2: supported sign-in check preserves unknown state, logs raw details to Host logger only, and returns plain user message", async (t) => {
  const dir = makeTempDir(t, "r1219-auth-check-");
  const fakeClaude = join(dir, "claude");
  writeFileSync(fakeClaude, "#!/bin/sh\nexit 0\n", "utf8");
  chmodSync(fakeClaude, 0o755);

  const hostWarnings = [];
  const authManager = new ProviderAuthManager({
    getCurrentConfig: () => ({ claude_command: fakeClaude }),
    logger: { warn: (line) => hostWarnings.push(line) },
    execFileFn: async () => {
      const err = new Error("Command failed: claude auth status");
      err.stderr = "internal stack trace: ENOENT /tmp/secret-socket owned descendant";
      throw err;
    },
  });

  const status = await authManager.getStatus("claude");
  assert.equal(status.state, "unknown");
  assert.match(status.message, /Could not determine Claude Code sign-in state/i);
  assert.match(status.message, /claude \/login/i);
  assert.doesNotMatch(status.message, /internal stack trace|owned descendant|ENOENT/i);
  assert.ok(
    hostWarnings.some((line) => line.includes("internal stack trace")),
    "Raw diagnostic details must remain in Host logs"
  );
});

const REPO_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..");

async function reserveFreePort() {
  return await new Promise((res, rej) => {
    const s = createNetServer();
    s.listen(0, "127.0.0.1", () => {
      const port = s.address().port;
      s.close(() => res(port));
    });
    s.on("error", rej);
  });
}

function spawnLoopbackHost({ tempHome, configDir, browseRoot, port, sitePort, backendUrl, logPath }) {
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
    OYSTERUN_EXPECTED_CLOUD_URL: backendUrl,
    OYSTERUN_MANAGED_TUNNEL_BOOTSTRAP_HOST: "bootstrap.rehearsal.invalid",
    OYSTERUN_MANAGED_TUNNEL_DOMAIN: "rehearsal.invalid",
    OYSTERUN_ROUTEC_MATRIX_STORAGE_PATH: join(configDir, "matrix", "homeserver.db"),
    OYSTERUN_ROUTEC_MATRIX_MEDIA_ROOT: join(configDir, "matrix", "media"),
  });
  const fd = openSync(logPath, "a");
  const child = spawn(process.execPath, ["server.mjs"], {
    cwd: join(REPO_ROOT, "host-service"),
    env,
    stdio: ["ignore", fd, fd],
  });
  closeSync(fd);
  return child;
}

async function stopLoopbackHost(child) {
  if (!child || child.exitCode !== null) return;
  child.kill("SIGTERM");
  await new Promise((done) => {
    const timer = setTimeout(() => {
      try { child.kill("SIGKILL"); } catch {}
      done();
    }, 5_000);
    child.once("exit", () => {
      clearTimeout(timer);
      done();
    });
  });
}

async function waitForHealth(baseUrl, child, logPath) {
  const deadline = Date.now() + 20_000;
  while (Date.now() < deadline) {
    if (child.exitCode !== null) {
      const log = readFileSync(logPath, "utf8").slice(-2000);
      throw new Error(`Host exited early (${child.exitCode}):\n${log}`);
    }
    try {
      const r = await fetch(`${baseUrl}/health`);
      if (r.ok) return;
    } catch {}
    await new Promise((r) => setTimeout(r, 100));
  }
  throw new Error("Timed out waiting for Host /health");
}

test("Item 1 live loopback: POST /dev/preferences/remote-access enforces unbound refusal, bound toggle Off retaining binding + surviving Host restart, eligible toggle On without re-binding, and suspended refusal", async (t) => {
  const root = makeTempDir(t, "r1219-live-remote-switch-");
  const tempHome = join(root, "home");
  const configDir = join(root, "config");
  const browseRoot = join(root, "projects");
  const logPath = join(root, "host.log");
  mkdirSync(tempHome, { recursive: true });
  mkdirSync(configDir, { recursive: true });
  mkdirSync(browseRoot, { recursive: true });

  let cloudBinding = {
    bound: true,
    bound_provider: "apple",
    bound_email_display: "owner@example.test",
    bound_user_id: "usr-live-1",
    claimed_at: "2026-12-24T00:00:00Z",
    owner_changed_on_rebind: false,
    remote_eligible: true,
    remote_ineligible_reason: null,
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
  t.after(() => fakeCloud.close());
  const cloudUrl = `http://127.0.0.1:${fakeCloud.address().port}`;
  const port = await reserveFreePort();
  const sitePort = await reserveFreePort();
  const dash = `http://127.0.0.1:${port}`;
  const DASH_PASS = "r1219-remote-switch-pass";

  const prevConfigDir = process.env.OYSTERUN_CONFIG_DIR;
  process.env.OYSTERUN_CONFIG_DIR = configDir;
  try {
    writeConfig({
      port,
      site_port: sitePort,
      dashboard_user: "admin",
      dashboard_password_hash: hashDashboardPassword(DASH_PASS),
      default_browse_path: browseRoot,
      managed_tunnel_enabled: false,
      managed_tunnel_status: "disabled",
      tunnel_provider: "none",
    });
    writeCloudIdentity({
      backend_url: cloudUrl,
      host_id: "h-r1219switch001",
      device_id: "h-r1219switch001",
      device_token: "synthetic-switch-tok",
      host_credential: "synthetic-switch-tok",
      bound: false,
    });
  } finally {
    if (prevConfigDir === undefined) delete process.env.OYSTERUN_CONFIG_DIR;
    else process.env.OYSTERUN_CONFIG_DIR = prevConfigDir;
  }

  let child = spawnLoopbackHost({ tempHome, configDir, browseRoot, port, sitePort, backendUrl: cloudUrl, logPath });
  t.after(async () => stopLoopbackHost(child));
  await waitForHealth(dash, child, logPath);

  const login = async () => {
    const r = await fetch(`${dash}/auth/login`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ username: "admin", password: DASH_PASS }),
    });
    assert.equal(r.status, 200);
    const body = await r.json();
    return body.token;
  };
  let token = await login();

  // 1. Unbound Host cannot turn Remote Access On.
  const unboundOn = await fetch(`${dash}/dev/preferences/remote-access`, {
    method: "POST",
    headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
    body: JSON.stringify({ enabled: true }),
  });
  assert.equal(unboundOn.status, 403);
  const unboundBody = await unboundOn.json();
  assert.equal(unboundBody.error_code, "account_required_for_managed_tunnel");

  // 2. Bind Host (via local summary matching fakeCloud), restart, then test toggle On (suspended -> 403), On (eligible -> 200), Off (-> 200 retaining binding), and restart persistence (stays Off!).
  await stopLoopbackHost(child);
  process.env.OYSTERUN_CONFIG_DIR = configDir;
  try {
    writeAccountBindingSummary({
      bound: true,
      bound_provider: "apple",
      bound_email_display: "owner@example.test",
      bound_user_id: "usr-live-1",
      claimed_at: "2026-12-24T00:00:00Z",
    });
  } finally {
    if (prevConfigDir === undefined) delete process.env.OYSTERUN_CONFIG_DIR;
    else process.env.OYSTERUN_CONFIG_DIR = prevConfigDir;
  }

  child = spawnLoopbackHost({ tempHome, configDir, browseRoot, port, sitePort, backendUrl: cloudUrl, logPath });
  await waitForHealth(dash, child, logPath);
  token = await login();

  // Suspended Host cannot turn Remote Access On.
  cloudBinding = {
    ...cloudBinding,
    remote_eligible: false,
    remote_ineligible_reason: "host_abuse_suspended",
  };
  const suspendedOn = await fetch(`${dash}/dev/preferences/remote-access`, {
    method: "POST",
    headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
    body: JSON.stringify({ enabled: true }),
  });
  assert.equal(suspendedOn.status, 403);
  const suspendedBody = await suspendedOn.json();
  assert.equal(suspendedBody.error_code, "host_abuse_suspended");
  assert.equal(suspendedBody.remote_enabled, false);

  // Eligible Host turns Remote Access On without re-binding.
  cloudBinding = {
    ...cloudBinding,
    remote_eligible: true,
    remote_ineligible_reason: null,
  };
  const eligibleOn = await fetch(`${dash}/dev/preferences/remote-access`, {
    method: "POST",
    headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
    body: JSON.stringify({ enabled: true }),
  });
  assert.equal(eligibleOn.status, 200);
  const eligibleBody = await eligibleOn.json();
  assert.equal(eligibleBody.remote_enabled, true);
  assert.equal(eligibleBody.preferences.managed_tunnel_enabled, true);
  assert.equal(eligibleBody.preferences.account.bound, true);

  // Turn Remote Access Off -> retains account binding and disables managed tunnel.
  const toggleOff = await fetch(`${dash}/dev/preferences/remote-access`, {
    method: "POST",
    headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
    body: JSON.stringify({ enabled: false }),
  });
  assert.equal(toggleOff.status, 200);
  const offBody = await toggleOff.json();
  assert.equal(offBody.remote_enabled, false);
  assert.equal(offBody.preferences.managed_tunnel_enabled, false);
  assert.equal(offBody.preferences.account.bound, true, "Account binding must stay intact when Remote Access is Off");

  // Restart Host -> Remote Access MUST remain Off and account binding MUST remain intact!
  await stopLoopbackHost(child);
  child = spawnLoopbackHost({ tempHome, configDir, browseRoot, port, sitePort, backendUrl: cloudUrl, logPath });
  await waitForHealth(dash, child, logPath);
  token = await login();

  const afterRestartRes = await fetch(`${dash}/dev/preferences`, {
    headers: { Authorization: `Bearer ${token}` },
  });
  assert.equal(afterRestartRes.status, 200);
  const afterRestartPrefs = await afterRestartRes.json();
  assert.equal(afterRestartPrefs.managed_tunnel_enabled, false, "Remote Access Off must persist across Host restart/reboot");
  assert.equal(afterRestartPrefs.account.bound, true, "Account binding must persist across Host restart/reboot");
});
