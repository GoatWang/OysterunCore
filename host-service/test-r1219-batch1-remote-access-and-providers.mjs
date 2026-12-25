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
import { getConfigPath, readConfig, writeAccountBindingSummary, writeCloudIdentity, writeConfig } from "./config.mjs";
import { hashDashboardPassword } from "./dashboard-password.mjs";
import { DashboardSessionStore } from "./dashboard-session-store.mjs";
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
    if (suspensionCode === "account_suspended") {
      assert.match(suspended.detail, /account is suspended/i);
      assert.doesNotMatch(suspended.detail, /suspended for this Host/i);
    } else {
      assert.match(suspended.detail, /suspended for this Host/i);
    }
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

function spawnLoopbackHost({
  tempHome,
  configDir,
  browseRoot,
  port,
  sitePort,
  backendUrl,
  logPath,
  omitTunnelEndpoints = false,
}) {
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
    ...(omitTunnelEndpoints
      ? {}
      : {
          OYSTERUN_MANAGED_TUNNEL_BOOTSTRAP_HOST: "bootstrap.rehearsal.invalid",
          OYSTERUN_MANAGED_TUNNEL_DOMAIN: "rehearsal.invalid",
        }),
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
  assert.equal(afterRestartPrefs.remote_runtime_enabled, false, "Remote Access runtime must stay Off after restart/reboot");
  assert.equal(afterRestartPrefs.account.bound, true, "Account binding must persist across Host restart/reboot");

  // 3. Persistence failure on On (isolated config file + parent dir read-only): must return 500, NEVER claim enabled or start tunnel.
  const hostConfigFile = (() => {
    const prev = process.env.OYSTERUN_CONFIG_DIR;
    process.env.OYSTERUN_CONFIG_DIR = configDir;
    try {
      return getConfigPath();
    } finally {
      if (prev === undefined) delete process.env.OYSTERUN_CONFIG_DIR;
      else process.env.OYSTERUN_CONFIG_DIR = prev;
    }
  })();
  const hostConfigParentDir = dirname(hostConfigFile);
  chmodSync(hostConfigFile, 0o400);
  chmodSync(hostConfigParentDir, 0o500);
  try {
    const failedOn = await fetch(`${dash}/dev/preferences/remote-access`, {
      method: "POST",
      headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
      body: JSON.stringify({ enabled: true }),
    });
    assert.equal(failedOn.status, 500, "Failed config write on enable must return HTTP 500");
    const failedOnBody = await failedOn.json();
    assert.equal(failedOnBody.error_code, "remote_access_persistence_failed");
    assert.equal(failedOnBody.remote_enabled, false, "Runtime must NOT become enabled when config persistence fails");
    assert.equal(failedOnBody.persisted_remote_enabled, false, "Saved preference must remain false");
    assert.equal(failedOnBody.remote_state, "local_only", "Remote state must remain local_only on failed On save");
  } finally {
    chmodSync(hostConfigParentDir, 0o700);
    chmodSync(hostConfigFile, 0o600);
  }

  // Verify On succeeds once configDir is writable, then prove persistence failure on Off reports HTTP 500 while safely stopping runtime!
  const reEnabled = await fetch(`${dash}/dev/preferences/remote-access`, {
    method: "POST",
    headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
    body: JSON.stringify({ enabled: true }),
  });
  assert.equal(reEnabled.status, 200);
  assert.equal((await reEnabled.json()).persisted_remote_enabled, true);

  chmodSync(hostConfigFile, 0o400);
  chmodSync(hostConfigParentDir, 0o500);
  try {
    const failedOff = await fetch(`${dash}/dev/preferences/remote-access`, {
      method: "POST",
      headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
      body: JSON.stringify({ enabled: false }),
    });
    assert.equal(failedOff.status, 500, "Failed config write on disable must return HTTP 500 instead of 200");
    const failedOffBody = await failedOff.json();
    assert.equal(failedOffBody.error_code, "remote_access_persistence_failed");
    assert.equal(failedOffBody.remote_enabled, false, "Runtime shutdown must still complete safely when Off save fails");
    assert.equal(failedOffBody.persisted_remote_enabled, true, "Response must honestly reflect that disk still has enabled=true");
    assert.equal(failedOffBody.remote_state, "local_only");
    assert.match(failedOffBody.error, /could not be saved|restart/i);
  } finally {
    chmodSync(hostConfigParentDir, 0o700);
    chmodSync(hostConfigFile, 0o600);
  }

  // 4. Overlapping transitions (concurrent On + Off): serialized safely so final runtime, saved config, and post-restart state agree!
  const [overlapOnRes, overlapOffRes] = await Promise.all([
    fetch(`${dash}/dev/preferences/remote-access`, {
      method: "POST",
      headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
      body: JSON.stringify({ enabled: true }),
    }),
    fetch(`${dash}/dev/preferences/remote-access`, {
      method: "POST",
      headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
      body: JSON.stringify({ enabled: false }),
    }),
  ]);
  assert.equal(overlapOnRes.status, 200);
  assert.equal(overlapOffRes.status, 200);
  const overlapOffBody = await overlapOffRes.json();
  assert.equal(overlapOffBody.remote_enabled, false);
  assert.equal(overlapOffBody.persisted_remote_enabled, false);
  assert.equal(overlapOffBody.remote_state, "local_only");

  const finalPrefsRes = await fetch(`${dash}/dev/preferences`, {
    headers: { Authorization: `Bearer ${token}` },
  });
  const finalPrefs = await finalPrefsRes.json();
  assert.equal(finalPrefs.managed_tunnel_enabled, false);
  assert.equal(finalPrefs.remote_runtime_enabled, false);
  assert.equal(finalPrefs.remote_state, "local_only");
  assert.equal(finalPrefs.account.bound, true);

  // Restart after overlapping On->Off -> must stay Off!
  await stopLoopbackHost(child);
  child = spawnLoopbackHost({ tempHome, configDir, browseRoot, port, sitePort, backendUrl: cloudUrl, logPath });
  await waitForHealth(dash, child, logPath);
  token = await login();
  const postOverlapRestartPrefs = await (
    await fetch(`${dash}/dev/preferences`, {
      headers: { Authorization: `Bearer ${token}` },
    })
  ).json();
  assert.equal(postOverlapRestartPrefs.managed_tunnel_enabled, false);
  assert.equal(postOverlapRestartPrefs.remote_runtime_enabled, false);
  assert.equal(postOverlapRestartPrefs.account.bound, true);

  // 5. Failed activation (non-prod Cloud without explicit tunnel endpoints): returns 503,
  //    leaves both runtime AND saved config.json disabled (never leaks enabled=true on failed activation).
  await stopLoopbackHost(child);
  child = spawnLoopbackHost({
    tempHome,
    configDir,
    browseRoot,
    port,
    sitePort,
    backendUrl: cloudUrl,
    logPath,
    omitTunnelEndpoints: true,
  });
  await waitForHealth(dash, child, logPath);
  token = await login();
  const failedActivateRes = await fetch(`${dash}/dev/preferences/remote-access`, {
    method: "POST",
    headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
    body: JSON.stringify({ enabled: true }),
  });
  assert.equal(failedActivateRes.status, 503);
  const failedActivateBody = await failedActivateRes.json();
  assert.equal(failedActivateBody.error_code, "tunnel_configuration_unavailable");
  assert.equal(failedActivateBody.remote_enabled, false);
  assert.equal(failedActivateBody.persisted_remote_enabled, false);
  assert.equal(failedActivateBody.remote_state, "local_only");

  const afterFailedActivatePrefs = await (
    await fetch(`${dash}/dev/preferences`, {
      headers: { Authorization: `Bearer ${token}` },
    })
  ).json();
  assert.equal(afterFailedActivatePrefs.managed_tunnel_enabled, false);
  assert.equal(afterFailedActivatePrefs.remote_runtime_enabled, false);
  assert.equal(afterFailedActivatePrefs.remote_state, "local_only");
});

test("owner_todo #2 redaction: secrets and filesystem paths are redacted across all 5 providers in stored last_error, operation logs, setup, and UI status", async (t) => {
  const dir = makeTempDir(t, "oysterun-b1-redact-");

  const syntheticToken = "synth_tok_abc123456";
  const syntheticApiKey = "sk-synthkey987654321";
  const syntheticBearer = "synthBearerVal12345678";
  const syntheticPath = "/opt/synth-owner/private/provider-bin";
  const opLogRows = [];
  const allProviders = ["claude", "codex", "xai", "agy", "opencode"];
  const setupCmdKeyByProvider = {
    claude: "claude_command",
    codex: "codex_command",
    xai: "grok_command",
  };

  const makeFailure = (provider) =>
    new Error(
      `Synthetic ${provider} upstream rejection token=${syntheticToken} api_key=${syntheticApiKey} Authorization: Bearer ${syntheticBearer} binary=${syntheticPath}`
    );

  const runner = new ProviderModelRefreshRunner({
    configDir: dir,
    backgroundRefreshEnabled: false,
    readConfigFn: () => ({}),
    getConfiguredProviderCommandFn: (id) => id,
    isProviderCommandAvailableFn: () => true,
    appendOperationLogFn: (row) => {
      opLogRows.push(row);
    },
    logger: { log() {}, warn() {}, error() {} },
    discoverClaudeAcpProviderModelsFn: async () => {
      throw makeFailure("claude");
    },
    discoverCodexProviderModelsFn: async () => {
      throw makeFailure("codex");
    },
    discoverGrokProviderModelsFn: async () => {
      throw makeFailure("xai");
    },
    discoverAgyProviderModelsFn: async () => {
      throw makeFailure("agy");
    },
    discoverOpencodeProviderModelsFn: async () => {
      throw makeFailure("opencode");
    },
  });

  for (const provider of allProviders) {
    const res = await runner.refreshProvider(provider, { source: "manual" });
    assert.equal(res.status, "error");

    const catalog = loadProviderModelCatalogState(provider, { configDir: dir });
    const persistedLastError = res.params.provider_runtime[provider].last_error;
    const statusError = catalog.status.error;
    const statusReason = catalog.status.last_attempt_reason;
    const runtimeError = catalog.status.runtime.last_error;

    for (const fieldValue of [persistedLastError, statusError, statusReason, runtimeError]) {
      assert.ok(fieldValue, `${provider}: error field should be present`);
      assert.doesNotMatch(fieldValue, new RegExp(syntheticToken), `${provider}: token leaked`);
      assert.doesNotMatch(fieldValue, new RegExp(syntheticApiKey), `${provider}: api_key leaked`);
      assert.doesNotMatch(fieldValue, new RegExp(syntheticBearer), `${provider}: bearer leaked`);
      assert.doesNotMatch(fieldValue, new RegExp(syntheticPath), `${provider}: path leaked`);
      assert.match(fieldValue, /<redacted>/, `${provider}: expected <redacted> marker`);
      assert.match(fieldValue, /<path_redacted>/, `${provider}: expected <path_redacted> marker`);
    }

    // Setup surface error must also redact secrets/paths cleanly for setup-refreshed providers.
    const setupCmdKey = setupCmdKeyByProvider[provider];
    if (setupCmdKey) {
      await assert.rejects(
        initializeFirstSetupProviderModels({
          configDir: dir,
          config: { [setupCmdKey]: provider },
          refreshProvider: async () => res,
        }),
        (err) => {
          const msg = String(err?.message || "");
          assert.doesNotMatch(msg, new RegExp(syntheticToken));
          assert.doesNotMatch(msg, new RegExp(syntheticApiKey));
          assert.doesNotMatch(msg, new RegExp(syntheticBearer));
          assert.doesNotMatch(msg, new RegExp(syntheticPath));
          return true;
        }
      );
    }
  }

  // Operation logs must also redact all synthetic secrets/paths.
  assert.equal(opLogRows.length, allProviders.length);
  for (const row of opLogRows) {
    const serialized = JSON.stringify(row);
    assert.doesNotMatch(serialized, new RegExp(syntheticToken));
    assert.doesNotMatch(serialized, new RegExp(syntheticApiKey));
    assert.doesNotMatch(serialized, new RegExp(syntheticBearer));
    assert.doesNotMatch(serialized, new RegExp(syntheticPath));
  }

  // Raw stack-only garbage falls back to plain actionable message instead of leaking noise.
  const stackFallback = formatProviderDiscoveryUserError(
    "codex",
    "Error: token=synth_only at run (file:///opt/synth-owner/app/index.mjs:12:4)"
  );
  assert.doesNotMatch(stackFallback, /synth_only|synth-owner|file:\/\//);
  assert.match(stackFallback, /Codex|codex login/i);
});

test("owner_todo #2 B2a/b: quoted/JSON secrets are redacted across all 5 providers and repeated passes preserve `claude /login` and safe URLs", async (t) => {
  const dir = makeTempDir(t, "oysterun-b2-quoted-");
  const dqTok = "dq_secret_val_901";
  const sqPass = "sq_pass_val_902";
  const jsonKey = "json_apikey_val_903";
  const jsonSec = "json_secret_val_904";
  const urlLeak = "url_tok_leak_905";
  const urlPass = "url_pass_leak_906";
  const urlUserOnlyTok = "synth_utok_105";
  const urlEmptyUserPass = "synth_epass_106";
  const urlFragTok = "synth_frag_107";
  const opLogRows = [];
  const allProviders = ["claude", "codex", "xai", "agy", "opencode"];
  const setupCmdKeyByProvider = {
    claude: "claude_command",
    codex: "codex_command",
    xai: "grok_command",
  };

  const makeQuotedFailure = (provider) =>
    new Error(
      `Upstream ${provider} rejected token="${dqTok}" password='${sqPass}' payload={"api_key": "${jsonKey}", "secret": "${jsonSec}"} url=https://svc:${urlPass}@api.example.test/v1?token=${urlLeak}#access_token=${urlFragTok} alt1=https://${urlUserOnlyTok}@api.example.test/v1 alt2=https://:${urlEmptyUserPass}@api.example.test/v1`
    );

  const runner = new ProviderModelRefreshRunner({
    configDir: dir,
    backgroundRefreshEnabled: false,
    readConfigFn: () => ({}),
    getConfiguredProviderCommandFn: (id) => id,
    isProviderCommandAvailableFn: () => true,
    appendOperationLogFn: (row) => {
      opLogRows.push(row);
    },
    logger: { log() {}, warn() {}, error() {} },
    discoverClaudeAcpProviderModelsFn: async () => {
      throw makeQuotedFailure("claude");
    },
    discoverCodexProviderModelsFn: async () => {
      throw makeQuotedFailure("codex");
    },
    discoverGrokProviderModelsFn: async () => {
      throw makeQuotedFailure("xai");
    },
    discoverAgyProviderModelsFn: async () => {
      throw makeQuotedFailure("agy");
    },
    discoverOpencodeProviderModelsFn: async () => {
      throw makeQuotedFailure("opencode");
    },
  });

  const forbidden = [
    dqTok,
    sqPass,
    jsonKey,
    jsonSec,
    urlLeak,
    urlPass,
    urlUserOnlyTok,
    urlEmptyUserPass,
    urlFragTok,
  ];
  for (const provider of allProviders) {
    const res = await runner.refreshProvider(provider, { source: "manual" });
    assert.equal(res.status, "error");
    const catalog = loadProviderModelCatalogState(provider, { configDir: dir });
    const fields = [
      res.params.provider_runtime[provider].last_error,
      res.providers?.[0]?.error || "",
      catalog.status.error,
      catalog.status.last_attempt_reason,
      catalog.status.runtime.last_error,
    ];
    for (const val of fields) {
      for (const secret of forbidden) {
        assert.doesNotMatch(String(val || ""), new RegExp(secret), `${provider}: leaked ${secret}`);
      }
    }
    // JSON-secret dump maps to known safe actionable guidance instead of echoing untrusted JSON.
    assert.match(catalog.status.last_attempt_reason, /couldn't load its model list right now|sign in|Host Terminal/i);
    if (provider === "claude") {
      assert.match(catalog.status.last_attempt_reason, /`claude \/login`/, "Repeated formatting must preserve `claude /login`");
      assert.doesNotMatch(catalog.status.last_attempt_reason, /claude <path_redacted>/);
    }

    const setupCmdKey = setupCmdKeyByProvider[provider];
    if (setupCmdKey) {
      await assert.rejects(
        initializeFirstSetupProviderModels({
          configDir: dir,
          config: { [setupCmdKey]: provider },
          refreshProvider: async () => res,
        }),
        (err) => {
          const msg = String(err?.message || "");
          for (const secret of forbidden) {
            assert.doesNotMatch(msg, new RegExp(secret));
          }
          if (provider === "claude") {
            assert.match(msg, /`claude \/login`/);
            assert.doesNotMatch(msg, /claude <path_redacted>/);
          }
          return true;
        }
      );
    }
  }

  for (const row of opLogRows) {
    const serialized = JSON.stringify(row);
    for (const secret of forbidden) {
      assert.doesNotMatch(serialized, new RegExp(secret), `operation_log leaked ${secret}`);
    }
  }

  // B2-R1 direct non-JSON URL userinfo checks (token-only & empty-user password) across all 5 providers.
  for (const provider of allProviders) {
    const userOnlyOut = formatProviderDiscoveryUserError(
      provider,
      `Upstream failed at https://${urlUserOnlyTok}@api.example.test/v1`
    );
    const emptyUserOut = formatProviderDiscoveryUserError(
      provider,
      `Upstream failed at https://:${urlEmptyUserPass}@api.example.test/v1`
    );
    assert.doesNotMatch(userOnlyOut, new RegExp(urlUserOnlyTok));
    assert.doesNotMatch(emptyUserOut, new RegExp(urlEmptyUserPass));
    assert.match(userOnlyOut, /https:\/\/<redacted>@api\.example\.test\/v1/);
    assert.match(emptyUserOut, /https:\/\/<redacted>@api\.example\.test\/v1/);
  }

  // B2b idempotency: repeated passes preserve `claude /login` and safe https URLs (including @ in path) without corrupting them.
  const firstPass = formatProviderDiscoveryUserError("claude", "ACP exited unexpectedly");
  const secondPass = formatProviderDiscoveryUserError("claude", firstPass);
  const thirdPass = formatProviderDiscoveryUserError("claude", secondPass);
  assert.equal(secondPass, firstPass);
  assert.equal(thirdPass, firstPass);
  assert.match(thirdPass, /`claude \/login`/);

  const safeUpdate = formatProviderDiscoveryUserError(
    "agy",
    "Antigravity (agy) is too old for Oysterun. Update it to 1.2.3 (see https://oysterun.com/docs/agy-update and https://oysterun.com/pkg/@oysterun/cli)."
  );
  const safeUpdatePass2 = formatProviderDiscoveryUserError("agy", safeUpdate);
  assert.equal(safeUpdatePass2, safeUpdate);
  assert.match(safeUpdatePass2, /https:\/\/oysterun\.com\/docs\/agy-update/);
  assert.match(safeUpdatePass2, /https:\/\/oysterun\.com\/pkg\/@oysterun\/cli/);
  assert.doesNotMatch(safeUpdatePass2, /https:<path_redacted>/);
});

test("B1-L1-03: account_suspended preserves truthful binding, revokes account sessions even when Off, handles recovery/unbind/host_abuse/old-partial Cloud responses safely", async (t) => {
  const root = makeTempDir(t, "r1219-b1-l1-03-acct-susp-");
  const tempHome = join(root, "home");
  const configDir = join(root, "config");
  const browseRoot = join(root, "projects");
  const logPath = join(root, "host.log");
  mkdirSync(tempHome, { recursive: true });
  mkdirSync(configDir, { recursive: true });
  mkdirSync(browseRoot, { recursive: true });

  let cloudBinding = {
    bound: true,
    bound_provider: "google",
    bound_email_display: "synth-owner@example.invalid",
    bound_user_id: "usr-b1-l1-03",
    claimed_at: "2026-12-24T00:00:00Z",
    owner_changed_on_rebind: false,
    remote_eligible: true,
    remote_ineligible_reason: null,
  };
  let unbindCalls = 0;
  const hostBindingHeaders = [];
  const fakeCloud = createHttpServer((req, res) => {
    const u = new URL(req.url, "http://127.0.0.1");
    if (u.pathname === "/v1/account/host-binding" && req.method === "GET") {
      hostBindingHeaders.push(req.headers["x-oysterun-binding-eligibility-aware"] || null);
      res.writeHead(200, { "Content-Type": "application/json" });
      res.end(JSON.stringify(cloudBinding));
      return;
    }
    if (u.pathname === "/v1/account/unbind" && req.method === "POST") {
      unbindCalls += 1;
      cloudBinding = {
        bound: false,
        bound_provider: null,
        bound_email_display: null,
        bound_user_id: null,
        claimed_at: null,
        owner_changed_on_rebind: false,
        remote_eligible: false,
        remote_ineligible_reason: "account_required_for_managed_tunnel",
      };
      res.writeHead(200, { "Content-Type": "application/json" });
      res.end(JSON.stringify({ status: "unbound", host_id: "h-r1219susp001", was_bound: true }));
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
  const DASH_PASS = "r1219-acct-susp-pass";
  const pwToken = "pw_b1_l1_03_" + "1".repeat(32);
  const acctToken = "acct_b1_l1_03_" + "2".repeat(32);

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
      host_id: "h-r1219susp001",
      device_id: "h-r1219susp001",
      device_token: "synthetic-susp-tok",
      host_credential: "synthetic-susp-tok",
    });
    writeAccountBindingSummary({
      bound_provider: "google",
      bound_email_display: "synth-owner@example.invalid",
      bound_user_id: "usr-b1-l1-03",
      claimed_at: "2026-12-24T00:00:00Z",
    });
    const store = new DashboardSessionStore({ configDir });
    const now = Date.now();
    store.set(pwToken, { issuedAtMs: now, source: "password" });
    store.set(acctToken, { issuedAtMs: now, source: "account", userId: "usr-b1-l1-03" });
  } finally {
    if (prevConfigDir === undefined) delete process.env.OYSTERUN_CONFIG_DIR;
    else process.env.OYSTERUN_CONFIG_DIR = prevConfigDir;
  }

  let child = spawnLoopbackHost({ tempHome, configDir, browseRoot, port, sitePort, backendUrl: cloudUrl, logPath });
  t.after(async () => stopLoopbackHost(child));
  await waitForHealth(dash, child, logPath);

  const pwHeaders = { Cookie: `oysterun_dashboard_token=${pwToken}`, Origin: dash, "Content-Type": "application/json" };
  const acctHeaders = { Cookie: `oysterun_dashboard_token=${acctToken}`, Origin: dash };

  // Pre-condition: Remote Access is Off (Local only), bound=true, both password and account sessions work.
  assert.equal((await fetch(`${dash}/dev/preferences/account`, { headers: acctHeaders })).status, 200);
  assert.equal((await fetch(`${dash}/dev/preferences/account`, { headers: pwHeaders })).status, 200);

  // 1. Account suspended in Cloud (bound=true, remote_eligible=false, account_suspended) while Remote Access is Off!
  cloudBinding = {
    ...cloudBinding,
    bound: true,
    remote_eligible: false,
    remote_ineligible_reason: "account_suspended",
  };
  const suspOn = await fetch(`${dash}/dev/preferences/remote-access`, {
    method: "POST",
    headers: pwHeaders,
    body: JSON.stringify({ enabled: true }),
  });
  assert.equal(suspOn.status, 403);
  const suspBody = await suspOn.json();
  assert.equal(suspBody.error_code, "account_suspended");
  assert.match(suspBody.error, /account is suspended/i);
  assert.equal(suspBody.account?.bound, true);
  assert.equal(suspBody.remote_enabled, false);
  assert.equal(suspBody.remote_state, "local_only");

  // Account-sourced session MUST be revoked even though Remote Access was Off; local password session stays 200!
  assert.equal((await fetch(`${dash}/dev/preferences/account`, { headers: acctHeaders })).status, 401);
  const prefsSuspRes = await fetch(`${dash}/dev/preferences`, { headers: pwHeaders });
  assert.equal(prefsSuspRes.status, 200);
  const prefsSusp = await prefsSuspRes.json();
  assert.equal(prefsSusp.account?.bound, true);
  assert.equal(prefsSusp.account?.bound_provider, "google");
  assert.equal(prefsSusp.account?.bound_email_display, "synth-owner@example.invalid");
  assert.equal(prefsSusp.managed_tunnel_enabled, false);
  assert.equal(prefsSusp.managed_tunnel_status_reason, "account_suspended");
  assert.match(prefsSusp.managed_tunnel_status_detail, /account is suspended/i);

  // 2. Host abuse suspension control keeps Host-specific wording and bound=true.
  cloudBinding = {
    ...cloudBinding,
    bound: true,
    remote_eligible: false,
    remote_ineligible_reason: "host_abuse_suspended",
  };
  const hostSuspOn = await fetch(`${dash}/dev/preferences/remote-access`, {
    method: "POST",
    headers: pwHeaders,
    body: JSON.stringify({ enabled: true }),
  });
  assert.equal(hostSuspOn.status, 403);
  assert.equal((await hostSuspOn.json()).error_code, "host_abuse_suspended");
  const prefsHostSusp = await (await fetch(`${dash}/dev/preferences`, { headers: pwHeaders })).json();
  assert.equal(prefsHostSusp.account?.bound, true);
  assert.equal(prefsHostSusp.managed_tunnel_status_reason, "host_abuse_suspended");
  assert.match(prefsHostSusp.managed_tunnel_status_detail, /suspended for this Host/i);

  // 3. Recovery after lifting suspension clears Suspended state without re-binding.
  cloudBinding = {
    ...cloudBinding,
    bound: true,
    remote_eligible: true,
    remote_ineligible_reason: null,
  };
  const syncRec = await fetch(`${dash}/dev/preferences/account?sync=1&require_eligibility=1`, {
    headers: pwHeaders,
  });
  assert.equal(syncRec.status, 200);
  const syncRecBody = await syncRec.json();
  assert.equal(syncRecBody.account?.bound, true);
  assert.equal(syncRecBody.remote_eligible, true);
  const prefsRec = await (await fetch(`${dash}/dev/preferences`, { headers: pwHeaders })).json();
  assert.equal(prefsRec.managed_tunnel_status_reason, "managed_tunnel_disabled");

  // 4. Partial Cloud response omitting remote_eligible fails closed (never widens access).
  cloudBinding = {
    bound: true,
    bound_provider: "google",
    bound_email_display: "synth-owner@example.invalid",
    bound_user_id: "usr-b1-l1-03",
    claimed_at: "2026-12-24T00:00:00Z",
    owner_changed_on_rebind: false,
  };
  const partialOn = await fetch(`${dash}/dev/preferences/remote-access`, {
    method: "POST",
    headers: pwHeaders,
    body: JSON.stringify({ enabled: true }),
  });
  assert.equal(partialOn.status, 503);
  assert.equal((await partialOn.json()).error_code, "host_account_eligibility_unknown");

  // 5. True unbind after suspension (local explicit Unbind Account clears both binding and Suspended).
  cloudBinding = {
    bound: true,
    bound_provider: "google",
    bound_email_display: "synth-owner@example.invalid",
    bound_user_id: "usr-b1-l1-03",
    claimed_at: "2026-12-24T00:00:00Z",
    owner_changed_on_rebind: false,
    remote_eligible: false,
    remote_ineligible_reason: "account_suspended",
  };
  assert.equal(
    (await fetch(`${dash}/dev/preferences/remote-access`, {
      method: "POST",
      headers: pwHeaders,
      body: JSON.stringify({ enabled: true }),
    })).status,
    403
  );
  const unbindRes = await fetch(`${dash}/dev/preferences/account/unbind`, {
    method: "POST",
    headers: pwHeaders,
    body: "{}",
  });
  assert.equal(unbindRes.status, 200);
  assert.equal(unbindCalls, 1);
  const prefsUnbound = await (await fetch(`${dash}/dev/preferences`, { headers: pwHeaders })).json();
  assert.equal(prefsUnbound.account?.bound, false);
  assert.equal(prefsUnbound.managed_tunnel_status_reason, "managed_tunnel_disabled");
  const afterUnbindOn = await fetch(`${dash}/dev/preferences/remote-access`, {
    method: "POST",
    headers: pwHeaders,
    body: JSON.stringify({ enabled: true }),
  });
  assert.equal(afterUnbindOn.status, 403);
  assert.equal((await afterUnbindOn.json()).error_code, "account_required_for_managed_tunnel");

  // 6. Old Cloud response (bound=false + account_suspended) NEVER invents ownership from cached summary,
  //    still returns 403 account_suspended on that sync, and clears local binding cleanly.
  await stopLoopbackHost(child);
  process.env.OYSTERUN_CONFIG_DIR = configDir;
  try {
    writeAccountBindingSummary({
      bound_provider: "google",
      bound_email_display: "synth-owner@example.invalid",
      bound_user_id: "usr-b1-l1-03",
      claimed_at: "2026-12-24T00:00:00Z",
    });
  } finally {
    if (prevConfigDir === undefined) delete process.env.OYSTERUN_CONFIG_DIR;
    else process.env.OYSTERUN_CONFIG_DIR = prevConfigDir;
  }
  cloudBinding = {
    bound: true,
    bound_provider: "google",
    bound_email_display: "synth-owner@example.invalid",
    bound_user_id: "usr-b1-l1-03",
    claimed_at: "2026-12-24T00:00:00Z",
    owner_changed_on_rebind: false,
    remote_eligible: true,
    remote_ineligible_reason: null,
  };
  child = spawnLoopbackHost({ tempHome, configDir, browseRoot, port, sitePort, backendUrl: cloudUrl, logPath });
  await waitForHealth(dash, child, logPath);
  await new Promise((r) => setTimeout(r, 250));

  cloudBinding = {
    bound: false,
    bound_provider: null,
    bound_email_display: null,
    bound_user_id: null,
    claimed_at: null,
    owner_changed_on_rebind: false,
    remote_eligible: false,
    remote_ineligible_reason: "account_suspended",
  };
  const oldCloudOn = await fetch(`${dash}/dev/preferences/remote-access`, {
    method: "POST",
    headers: pwHeaders,
    body: JSON.stringify({ enabled: true }),
  });
  assert.equal(oldCloudOn.status, 403);
  const oldCloudBody = await oldCloudOn.json();
  assert.equal(oldCloudBody.error_code, "account_suspended");
  assert.equal(oldCloudBody.account?.bound, false, "Must never invent bound=true when Cloud reports bound=false");
  const prefsAfterOld = await (await fetch(`${dash}/dev/preferences`, { headers: pwHeaders })).json();
  assert.equal(prefsAfterOld.account?.bound, false);
  assert.equal(prefsAfterOld.managed_tunnel_status_reason, "managed_tunnel_disabled");

  // Verify every GET /v1/account/host-binding sent the explicit opt-in header.
  assert.ok(hostBindingHeaders.length > 0, "Expected host-binding requests");
  assert.ok(
    hostBindingHeaders.every((v) => v === "1"),
    `Expected X-Oysterun-Binding-Eligibility-Aware: 1 on all host-binding calls, got ${JSON.stringify(hostBindingHeaders)}`
  );

  // 7. POST /dev/preferences/account/bind-complete with suspended unchanged owner under BOTH Remote Access Off and Remote Access On:
  //    MUST revoke "account" sessions (401), tear down active Managed Tunnel when On, preserve binding (bound=true, account_suspended), and keep local "password" session valid (200).
  for (const remoteInitiallyOn of [false, true]) {
    await stopLoopbackHost(child);
    const bcAcctToken = `acct_bc_${remoteInitiallyOn ? "on" : "off"}_` + "3".repeat(32);
    process.env.OYSTERUN_CONFIG_DIR = configDir;
    try {
      writeConfig({
        managed_tunnel_enabled: remoteInitiallyOn,
        managed_tunnel_status: remoteInitiallyOn ? "ready" : "disabled",
      });
      writeAccountBindingSummary({
        bound_provider: "google",
        bound_email_display: "synth-owner@example.invalid",
        bound_user_id: "usr-b1-l1-03",
        claimed_at: "2026-12-24T00:00:00Z",
      });
      const store = new DashboardSessionStore({ configDir });
      const now = Date.now();
      store.set(pwToken, { issuedAtMs: now, source: "password" });
      store.set(bcAcctToken, { issuedAtMs: now, source: "account", userId: "usr-b1-l1-03" });
    } finally {
      if (prevConfigDir === undefined) delete process.env.OYSTERUN_CONFIG_DIR;
      else process.env.OYSTERUN_CONFIG_DIR = prevConfigDir;
    }

    cloudBinding = {
      bound: true,
      bound_provider: "google",
      bound_email_display: "synth-owner@example.invalid",
      bound_user_id: "usr-b1-l1-03",
      claimed_at: "2026-12-24T00:00:00Z",
      owner_changed_on_rebind: false,
      remote_eligible: true,
      remote_ineligible_reason: null,
    };
    child = spawnLoopbackHost({
      tempHome,
      configDir,
      browseRoot,
      port,
      sitePort,
      backendUrl: cloudUrl,
      logPath,
    });
    await waitForHealth(dash, child, logPath);
    await new Promise((r) => setTimeout(r, 250));

    const bcAcctHeaders = { Cookie: `oysterun_dashboard_token=${bcAcctToken}`, Origin: dash };
    assert.equal(
      (await fetch(`${dash}/dev/preferences/account`, { headers: bcAcctHeaders })).status,
      200,
      `Pre-bind-complete account session must be valid (remoteInitiallyOn=${remoteInitiallyOn})`
    );
    const preBcPrefs = await (await fetch(`${dash}/dev/preferences`, { headers: pwHeaders })).json();
    assert.equal(preBcPrefs.managed_tunnel_enabled, remoteInitiallyOn);
    assert.equal(preBcPrefs.remote_runtime_enabled, remoteInitiallyOn);

    // Owner suspended (unchanged owner_user_id) -> POST /dev/preferences/account/bind-complete
    cloudBinding = {
      ...cloudBinding,
      bound: true,
      remote_eligible: false,
      remote_ineligible_reason: "account_suspended",
    };
    const bcRes = await fetch(`${dash}/dev/preferences/account/bind-complete`, {
      method: "POST",
      headers: pwHeaders,
      body: "{}",
    });
    assert.equal(bcRes.status, 200);
    const bcBody = await bcRes.json();
    assert.equal(bcBody.status, "bound");
    assert.equal(bcBody.account?.bound, true);
    assert.equal(bcBody.remote_state, "local_only");

    // Account session MUST be revoked (401), local password session MUST remain valid (200)!
    assert.equal(
      (await fetch(`${dash}/dev/preferences/account`, { headers: bcAcctHeaders })).status,
      401,
      `bind-complete must revoke account session (remoteInitiallyOn=${remoteInitiallyOn})`
    );
    const afterBcPrefsRes = await fetch(`${dash}/dev/preferences`, { headers: pwHeaders });
    assert.equal(afterBcPrefsRes.status, 200);
    const afterBcPrefs = await afterBcPrefsRes.json();
    assert.equal(afterBcPrefs.account?.bound, true);
    assert.equal(afterBcPrefs.managed_tunnel_enabled, false);
    assert.equal(afterBcPrefs.remote_runtime_enabled, false);
    assert.equal(afterBcPrefs.remote_state, "local_only");
    assert.equal(afterBcPrefs.managed_tunnel_status_reason, "account_suspended");
    assert.match(afterBcPrefs.managed_tunnel_status_detail, /account is suspended/i);
  }
});
