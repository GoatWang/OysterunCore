import { readyUserLoginShellPath } from "./user-login-shell-path-test-support.mjs";
// P452: the production-isolation guard runs before any Host module is imported.
import "./production-isolation-test-guard.mjs";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import test from "node:test";
import { hostStoragePath } from "./storage-layout.mjs";
import { isSessionCollectionLiveSessionAdmitted } from "./session-collection-service.mjs";
import { fileURLToPath } from "node:url";

const __dirname = dirname(fileURLToPath(import.meta.url));
const repositoryRoot = join(__dirname, "..");
const testRoot = mkdtempSync(join(tmpdir(), "oysterun-p201-a2-process-"));
const configDir = join(testRoot, "config");
const homeDir = join(testRoot, "home");
const agentRoot = join(testRoot, "projects", "p201-a2-agent-root");
const agentFolder = join(agentRoot, "live-agent");
const missingAgentFolder = join(agentRoot, "missing-agent");
const matrixPath = join(configDir, "matrix", "homeserver.sqlite");
const desiredStatePath = () => hostStoragePath(configDir, "desired-open-sessions.json");
const hostConfigPath = () => hostStoragePath(configDir, "config.json");
const dashboardPassword = "p201-a2-test-password";
const stackName = "p201-a2-process-boundary";
const processReceipts = [];
mkdirSync(agentFolder, { recursive: true });
mkdirSync(homeDir, { recursive: true });

const originalConfigDir = process.env.OYSTERUN_CONFIG_DIR;
process.env.OYSTERUN_CONFIG_DIR = configDir;
const { writeConfig } = await import(`./config.mjs?p201a2=${Date.now()}`);
const { hashDashboardPassword } = await import(
  `./dashboard-password.mjs?p201a2=${Date.now()}`
);
const { DesiredOpenSessionStateOwner } = await import(
  `./desired-open-session-state.mjs?p201a2=${Date.now()}`
);
const { updateSessionRecord } = await import(`./session-history.mjs?p201a2=${Date.now()}`);
const { SessionManager } = await import(
  `./session-manager.mjs?p201a2=${Date.now()}`
);
writeConfig({
  dashboard_user: "admin",
  dashboard_password_hash: hashDashboardPassword(dashboardPassword),
  default_browse_path: agentRoot,
  debug_fixture_provider_enabled: true,
  device_id: "p201-a2-boundary-host",
  device_token: "p201-a2-boundary-device-token",
  cloud_registration_state: "registered",
});
if (originalConfigDir === undefined) delete process.env.OYSTERUN_CONFIG_DIR;
else process.env.OYSTERUN_CONFIG_DIR = originalConfigDir;

async function reserveAllowedPort() {
  while (true) {
    const port = await new Promise((resolve, reject) => {
      const server = createServer();
      server.once("error", reject);
      server.listen(0, "127.0.0.1", () => {
        const address = server.address();
        server.close((error) => (error ? reject(error) : resolve(address.port)));
      });
    });
    if (port !== 8802 && port !== 4402) return port;
  }
}

async function waitFor(label, callback, timeoutMs = 20_000) {
  const deadline = Date.now() + timeoutMs;
  let lastError = null;
  while (Date.now() < deadline) {
    try {
      const value = await callback();
      if (value) return value;
    } catch (error) {
      lastError = error;
    }
    await new Promise((resolve) => setTimeout(resolve, 30));
  }
  throw new Error(
    `Timed out waiting for ${label}${lastError ? `: ${lastError.message}` : ""}`
  );
}

async function requestJson(baseUrl, path, options = {}) {
  const response = await fetch(`${baseUrl}${path}`, {
    method: options.method || "GET",
    headers: {
      ...(options.token ? { Authorization: `Bearer ${options.token}` } : {}),
      ...(options.body ? { "Content-Type": "application/json" } : {}),
    },
    body: options.body ? JSON.stringify(options.body) : undefined,
  });
  return { status: response.status, body: await response.json() };
}

function buildChildEnvironment(port, overrides = {}) {
  const environment = { ...process.env };
  for (const key of [
    "OYSTERUN_ROUTEC_STACK_NAME",
    "OYSTERUN_STACK_NAME",
    "OYSTERUN_STACK",
    "OYSTERUN_RELEASE_STACK",
    "OYSTERUN_ROUTEC_STACK_ROOT",
    "OYSTERUN_HOST_ORIGIN",
    "OYSTERUN_SESSION_ID",
    "OYSTERUN_AGENT_ID",
    "OYSTERUN_CAPABILITY_TOKEN",
  ]) {
    delete environment[key];
  }
  return {
    ...environment,
    HOME: homeDir,
    OYSTERUN_CONFIG_DIR: configDir,
    OYSTERUN_PORT: String(port),
    OYSTERUN_STACK: stackName,
    OYSTERUN_ROUTEC_MATRIX_STORAGE_PATH: matrixPath,
    OYSTERUN_BOUNDARY_TEST: "1",
    OYSTERUN_REPO_ROOT: repositoryRoot,
    ...overrides,
  };
}

async function startHost(port, label, environmentOverrides = {}) {
  const logs = [];
  const child = spawn(process.execPath, ["server.mjs"], {
    cwd: __dirname,
    env: buildChildEnvironment(port, environmentOverrides),
    stdio: ["ignore", "pipe", "pipe"],
  });
  child.stdout.on("data", (chunk) => logs.push(chunk.toString()));
  child.stderr.on("data", (chunk) => logs.push(chunk.toString()));
  const baseUrl = `http://127.0.0.1:${port}`;
  try {
    await waitFor(`${label} health`, async () => {
      const response = await fetch(`${baseUrl}/health`);
      return response.ok;
    });
    const login = await requestJson(baseUrl, "/auth/login", {
      method: "POST",
      body: { username: "admin", password: dashboardPassword },
    });
    assert.equal(login.status, 200, JSON.stringify(login.body));
    assert.equal(typeof login.body.token, "string");
    processReceipts.push({ label, pid: child.pid, event: "started" });
    return { child, baseUrl, token: login.body.token, logs };
  } catch (error) {
    child.kill("SIGKILL");
    throw new Error(`${error.message}\n${logs.join("").slice(-12_000)}`);
  }
}

async function stopHost(host, signal, label) {
  if (host.child.exitCode !== null || host.child.signalCode !== null) return;
  const exited = new Promise((resolve) => {
    host.child.once("exit", (code, exitSignal) => resolve({ code, exitSignal }));
  });
  host.child.kill(signal);
  let timeout = null;
  const result = await Promise.race([
    exited,
    new Promise((_, reject) => {
      timeout = setTimeout(
        () => reject(new Error(`${label} did not exit`)),
        10_000
      );
    }),
  ]).finally(() => clearTimeout(timeout));
  processReceipts.push({
    label,
    pid: host.child.pid,
    event: "exited",
    requested_signal: signal,
    exit_code: result.code,
    exit_signal: result.exitSignal,
  });
}

async function readSessions(host) {
  const response = await requestJson(host.baseUrl, "/sessions", {
    token: host.token,
  });
  assert.equal(response.status, 200, JSON.stringify(response.body));
  return response.body;
}

async function waitForSessionIds(host, expectedIds, label) {
  const expected = [...expectedIds].sort();
  return await waitFor(label, async () => {
    const body = await readSessions(host);
    const actual = body.sessions.map((session) => session.sessionId).sort();
    return JSON.stringify(actual) === JSON.stringify(expected) ? body : null;
  });
}

function requestFixtureSession(host, suffix) {
  return requestJson(host.baseUrl, "/session/start", {
    method: "POST",
    token: host.token,
    body: {
      agent_id: `p201-a2-agent-${suffix}`,
      agent_folder: agentFolder,
      session_name: `P201 A2 ${suffix}`,
      provider: "debug-fixture",
      model: "0.5s",
      permission_mode: "default",
    },
  });
}

async function startFixtureSession(host, suffix) {
  const response = await requestFixtureSession(host, suffix);
  assert.equal(response.status, 200, JSON.stringify(response.body));
  assert.equal(typeof response.body.session_id, "string");
  return response.body.session_id;
}

function addFailureFixtures() {
  const state = JSON.parse(readFileSync(desiredStatePath(), "utf8"));
  const base = state.sessions[0];
  delete base.restore_failed_reason;
  delete base.restore_failed_at;
  state.sessions.push(
    {
      ...base,
      session_id: "p201-a2-missing-folder",
      session_name: "P201 A2 missing folder",
      agent_id: "p201-a2-missing-folder-agent",
      agent_folder: missingAgentFolder,
    },
    {
      ...base,
      session_id: "p201-a2-missing-provider",
      session_name: "P201 A2 missing provider",
      agent_id: "p201-a2-missing-provider-agent",
      provider: "p201-a2-unavailable-provider",
      provider_resume_id: "p201-a2-provider-resume",
    },
    {
      ...base,
      session_id: "p201-a2-invalid-resume",
      session_name: "P201 A2 invalid resume",
      agent_id: "p201-a2-invalid-resume-agent",
      provider: "codex",
      provider_resume_id: null,
      provider_thread_id: null,
    }
  );
  state.updated_at = new Date().toISOString();
  writeFileSync(desiredStatePath(), `${JSON.stringify(state, null, 2)}\n`, {
    mode: 0o600,
  });
}

async function assertPortReleased(port) {
  await new Promise((resolve, reject) => {
    const server = createServer();
    server.once("error", reject);
    server.listen(port, "127.0.0.1", () => server.close(resolve));
  });
}

test("P201 A2 source exposes the default-enabled preference and explicit manual action", () => {
  const preferencesSurface = readFileSync(
    join(repositoryRoot, "dev", "client", "web-chat", "src", "oysterun", "surfaces", "settings", "HostPreferencesSurface.tsx"),
    "utf8"
  );
  assert.match(preferencesSurface, /Restore previous Sessions after restart/);
  assert.match(preferencesSurface, /id="host-restore-previous-sessions-btn"/);
  assert.match(preferencesSurface, /requestOysterunSessionSurface\('\/sessions\/restore-previous',\s*\{\s*method:\s*'POST'/);
  const persistedConfig = JSON.parse(
    readFileSync(hostConfigPath(), "utf8")
  );
  assert.equal(persistedConfig.restore_previous_sessions_after_restart, true);
});

test("P201/P257 Running Sessions projects retained state without blind row retry", () => {
  const serverSource = readFileSync(join(__dirname, "server.mjs"), "utf8");
  assert.match(
    readFileSync(join(__dirname, "desired-open-restore-wait.mjs"), "utf8"),
    /reason: "restore_timeout"/
  );
  assert.match(serverSource, /from "\.\/desired-open-restore-wait\.mjs"/);
  assert.match(serverSource, /sessionIds: sessionId \? \[sessionId\] : null/);
  const reconciliationSource = serverSource.slice(
    serverSource.indexOf("async function executeDesiredOpenReconciliation"),
    serverSource.indexOf("async function reconcileHostRestartRestoreOnBoot")
  );
  assert.equal(reconciliationSource.includes("sessionManager.start("), false);
  assert.match(
    reconciliationSource,
    /sessionManager\.restoreDesiredOpenSessions\(/
  );
});

test("P201 A2 classifies an existing provider authentication distinction", async () => {
  const previousConfigDir = process.env.OYSTERUN_CONFIG_DIR;
  process.env.OYSTERUN_CONFIG_DIR = configDir;
  try {
    const manager = new SessionManager({
      userLoginShellPath: readyUserLoginShellPath(),
      desiredOpenStateOwner: new DesiredOpenSessionStateOwner({
        configDir,
        stackName,
      }),
      getCurrentConfig: () => ({ debug_fixture_provider_enabled: true }),
      providerTrust: {
        getStatus: () => ({ trusted: true }),
        ensure: () => ({ trusted: true, wrote: false }),
      },
    });
    const session = manager.start({
      sessionId: "p201-a2-provider-login-required",
      sessionName: "P201 A2 provider login required",
      agentId: "p201-a2-provider-login-agent",
      cwd: agentFolder,
      provider: "debug-fixture",
    });
    session.emit(
      "error",
      Object.assign(new Error("Provider login required"), {
        error_scope: "provider_authentication",
        authentication_failed: true,
      })
    );
    assert.equal(
      manager.getDesiredOpenRestoreOutcome(session.id).reason,
      null,
      "P424 does not project the provider-auth shell as failed History"
    );
    assert.equal(manager.getSession(session.id), session);
    assert.equal(session.chatShellReady, true);
    assert.equal(session.providerReady, false);
    assert.ok(session.providerAuthRequired);
    assert.equal(
      isSessionCollectionLiveSessionAdmitted(session, {
        host_session_id: session.id,
        host_agent_id: session.agentId,
        matrix_room_id: "!p201-provider-login:oysterun.local",
      }),
      true,
      "P424 keeps the provider-auth shell in Running"
    );
    const restarted = await manager.restartSession(session.id);
    assert.equal(restarted.id, session.id);
    assert.equal(manager.getSession(session.id), restarted);
    assert.equal(restarted.providerAuthRequired, undefined);
    manager.markDesiredOpenRestoreFailure(restarted.id, {
      reason: "restore_timeout",
      reconciliationId: "p201-a2-timeout-terminal",
    });
    restarted.emit("error", new Error("Provider runtime exited after timeout"));
    assert.equal(
      manager.getDesiredOpenRestoreOutcome(restarted.id).reason,
      "restore_timeout"
    );
    await manager.stopSession(restarted.id);
  } finally {
    if (previousConfigDir === undefined) delete process.env.OYSTERUN_CONFIG_DIR;
    else process.env.OYSTERUN_CONFIG_DIR = previousConfigDir;
  }
});

test("P201 A2 reconciles desired Sessions across graceful, SIGKILL, and fresh processes", async () => {
  const port = await reserveAllowedPort();
  assert.notEqual(port, 8802);
  assert.notEqual(port, 4402);
  let host = null;
  try {
    host = await startHost(port, "initial_process");
    const unauthenticatedRead = await requestJson(
      host.baseUrl,
      "/dev/preferences"
    );
    assert.equal(unauthenticatedRead.status, 401);
    const unauthenticatedUpdate = await requestJson(
      host.baseUrl,
      "/dev/preferences",
      {
        method: "PUT",
        body: { restore_previous_sessions_after_restart: false },
      }
    );
    assert.equal(unauthenticatedUpdate.status, 401);
    const unauthenticatedManual = await requestJson(
      host.baseUrl,
      "/sessions/restore-previous",
      { method: "POST" }
    );
    assert.equal(unauthenticatedManual.status, 401);
    let preferences = await requestJson(host.baseUrl, "/dev/preferences", {
      token: host.token,
    });
    assert.equal(preferences.status, 200, JSON.stringify(preferences.body));
    assert.equal(preferences.body.restore_previous_sessions_after_restart, true);

    const historyId = await startFixtureSession(host, "history");
    const stopHistory = await requestJson(host.baseUrl, "/session/stop", {
      method: "POST", token: host.token, body: { session_id: historyId },
    });
    assert.equal(stopHistory.status, 200, JSON.stringify(stopHistory.body));
    const retainedId = await startFixtureSession(host, "retained");
    const stoppedId = await startFixtureSession(host, "intentional-stop");
    await waitForSessionIds(
      host,
      [retainedId, stoppedId],
      "initial live Session ownership"
    );

    await stopHost(host, "SIGTERM", "graceful_service_stop");
    // Recreate history from before names were unique, with the Host stopped.
    const legacyName = "P201 A2 retained";
    updateSessionRecord(historyId, { session_name: legacyName });
    host = await startHost(port, "graceful_service_start");
    let restored = await waitForSessionIds(
      host,
      [retainedId, stoppedId],
      "graceful stop/start restore"
    );
    assert.equal(restored.sessions.find((row) => row.sessionId === retainedId).sessionName, legacyName);
    const restart = await requestJson(host.baseUrl, "/session/restart", {
      method: "POST", token: host.token, body: { session_id: retainedId },
    });
    assert.equal(restart.status, 200, JSON.stringify(restart.body));
    assert.equal(restart.body.session_id, retainedId);
    assert.equal(restart.body.session_name, legacyName);
    const newStart = await requestFixtureSession(host, "retained");
    const historyResume = await requestJson(host.baseUrl, "/session/resume", {
      method: "POST",
      token: host.token,
      body: { agent_id: "p201-a2-agent-history", session_id: historyId },
    });
    for (const conflict of [newStart, historyResume]) {
      assert.equal(conflict.status, 409, JSON.stringify(conflict.body));
      assert.match(conflict.body.error, /Session name P201 A2 retained is already in use/);
    }
    assert.equal(restored.desired_open_restore.prompt_replay, false);
    assert.equal(restored.desired_open_restore.terminal_command_replay, false);

    await stopHost(host, "SIGKILL", "sigkill_child_interruption");
    host = await startHost(port, "fresh_process_reboot_shape");
    await waitForSessionIds(
      host,
      [retainedId, stoppedId],
      "SIGKILL/fresh-process restore"
    );

    const stopped = await requestJson(host.baseUrl, "/session/stop", {
      method: "POST",
      token: host.token,
      body: { session_id: stoppedId },
    });
    assert.equal(stopped.status, 200, JSON.stringify(stopped.body));
    const desiredAfterStop = JSON.parse(readFileSync(desiredStatePath(), "utf8"));
    assert.equal(
      desiredAfterStop.sessions.some((session) => session.session_id === stoppedId),
      false
    );
    assert.equal(
      desiredAfterStop.sessions.some((session) => session.session_id === retainedId),
      true
    );

    const disabled = await requestJson(host.baseUrl, "/dev/preferences", {
      method: "PUT",
      token: host.token,
      body: { restore_previous_sessions_after_restart: false },
    });
    assert.equal(disabled.status, 200, JSON.stringify(disabled.body));
    assert.equal(
      disabled.body.preferences.restore_previous_sessions_after_restart,
      false
    );
    assert.equal(
      JSON.parse(readFileSync(hostConfigPath(), "utf8"))
        .restore_previous_sessions_after_restart,
      false
    );

    await stopHost(host, "SIGTERM", "preference_disabled_stop");
    host = await startHost(port, "preference_disabled_start");
    await waitForSessionIds(host, [], "preference-disabled automatic skip");
    preferences = await requestJson(host.baseUrl, "/dev/preferences", {
      token: host.token,
    });
    assert.equal(preferences.body.restore_previous_sessions_after_restart, false);
    assert.equal(
      preferences.body.desired_open_restore.status,
      "disabled_by_preference"
    );

    const manual = await requestJson(
      host.baseUrl,
      "/sessions/restore-previous",
      { method: "POST", token: host.token }
    );
    assert.equal(manual.status, 200, JSON.stringify(manual.body));
    assert.equal(manual.body.restore.trigger, "manual_restore_previous_sessions");
    await waitForSessionIds(host, [retainedId], "manual restore while disabled");
    const repeatedManual = await requestJson(
      host.baseUrl,
      "/sessions/restore-previous",
      { method: "POST", token: host.token }
    );
    assert.equal(repeatedManual.status, 200, JSON.stringify(repeatedManual.body));
    assert.equal(repeatedManual.body.restore.result.restored.length, 0);
    assert.equal(
      repeatedManual.body.restore.result.skipped[0].reason,
      "already_live"
    );

    const enabled = await requestJson(host.baseUrl, "/dev/preferences", {
      method: "PUT",
      token: host.token,
      body: { restore_previous_sessions_after_restart: true },
    });
    assert.equal(enabled.status, 200, JSON.stringify(enabled.body));
    // P361 S1: the per-Session interval only paces the queue. A Session that
    // becomes ready after it (here: interval 0) restores normally.
    await stopHost(host, "SIGTERM", "pacing_fixture_stop");
    host = await startHost(port, "pacing_only_process", {
      OYSTERUN_DESIRED_OPEN_RESTORE_SESSION_TIMEOUT_MS: "0",
    });
    preferences = await waitFor("ready after the pacing interval", async () => {
      const response = await requestJson(host.baseUrl, "/dev/preferences", {
        token: host.token,
      });
      return response.body.desired_open_restore.status === "completed"
        ? response
        : null;
    });
    assert.deepEqual(preferences.body.desired_open_restore.counts, {
      desired: 1,
      restored: 1,
      skipped: 0,
      failed: 0,
    });
    await waitForSessionIds(host, [retainedId], "ready after pacing stays live");

    // Only the total limit fails a Session that is still starting.
    await stopHost(host, "SIGTERM", "timeout_fixture_stop");
    host = await startHost(port, "timeout_classification_process", {
      OYSTERUN_DESIRED_OPEN_RESTORE_TOTAL_TIMEOUT_MS: "0",
    });
    preferences = await waitFor("terminal timeout classification", async () => {
      const response = await requestJson(host.baseUrl, "/dev/preferences", {
        token: host.token,
      });
      return response.body.desired_open_restore.status ===
        "completed_with_failures"
        ? response
        : null;
    });
    assert.deepEqual(preferences.body.desired_open_restore.counts, {
      desired: 1,
      restored: 0,
      skipped: 0,
      failed: 1,
    });
    assert.equal(
      preferences.body.desired_open_restore.sessions[0].state,
      "failed"
    );
    assert.equal(
      preferences.body.desired_open_restore.sessions[0].reason,
      "restore_timeout"
    );
    const timeoutSessionsProjection = await readSessions(host);
    assert.equal(
      timeoutSessionsProjection.desired_open_restore.sessions[0].reason,
      "restore_timeout"
    );
    assert.deepEqual(
      timeoutSessionsProjection.sessions.map((entry) => entry.sessionId),
      [],
      "a terminal restore timeout must leave Running"
    );

    const exactRetry = await requestJson(
      host.baseUrl,
      "/sessions/restore-previous",
      {
        method: "POST",
        token: host.token,
        body: { session_id: retainedId },
      }
    );
    assert.equal(exactRetry.status, 200, JSON.stringify(exactRetry.body));
    assert.equal(exactRetry.body.session_id, retainedId);
    assert.equal(
      exactRetry.body.restore.trigger,
      "manual_restore_previous_session"
    );
    assert.equal(exactRetry.body.restore.counts.desired, 0);
    assert.equal(exactRetry.body.restore.counts.failed, 0);
    assert.deepEqual(exactRetry.body.restore.result.restored, []);
    assert.equal(exactRetry.body.restore.sessions[0].state, "failed");
    const repeatExactRetry = await requestJson(
      host.baseUrl,
      "/sessions/restore-previous",
      {
        method: "POST",
        token: host.token,
        body: { session_id: retainedId },
      }
    );
    assert.equal(repeatExactRetry.status, 200);
    assert.equal(repeatExactRetry.body.restore.result.restored.length, 0);
    assert.deepEqual(repeatExactRetry.body.restore.result.skipped, []);

    await stopHost(host, "SIGTERM", "failure_fixture_stop");
    host = null;
    addFailureFixtures();

    host = await startHost(port, "failure_classification_process");
    await waitForSessionIds(host, [retainedId], "valid Session beside failures");
    preferences = await waitFor("visible restore failure classifications", async () => {
      const response = await requestJson(host.baseUrl, "/dev/preferences", {
        token: host.token,
      });
      if (response.status !== 200) return null;
      return response.body.desired_open_restore.status ===
        "completed_with_failures"
        ? response
        : null;
    });
    const outcomes = new Map(
      preferences.body.desired_open_restore.sessions.map((session) => [
        session.session_id,
        session,
      ])
    );
    assert.equal(outcomes.get(retainedId).state, "ready");
    assert.equal(
      outcomes.get("p201-a2-missing-folder").reason,
      "agent_folder_missing"
    );
    assert.equal(
      outcomes.get("p201-a2-missing-provider").reason,
      "provider_adapter_unavailable"
    );
    assert.equal(
      outcomes.get("p201-a2-invalid-resume").reason,
      "provider_resume_metadata_missing"
    );

    const exactFailedRetry = await requestJson(
      host.baseUrl,
      "/sessions/restore-previous",
      {
        method: "POST",
        token: host.token,
        body: { session_id: "p201-a2-missing-folder" },
      }
    );
    assert.equal(exactFailedRetry.status, 200);
    assert.deepEqual(exactFailedRetry.body.restore.counts, {
      desired: 0,
      restored: 0,
      skipped: 0,
      failed: 0,
    });
    assert.deepEqual(exactFailedRetry.body.restore.result.failed, []);
    const repeatExactFailedRetry = await requestJson(
      host.baseUrl,
      "/sessions/restore-previous",
      {
        method: "POST",
        token: host.token,
        body: { session_id: "p201-a2-missing-folder" },
      }
    );
    assert.deepEqual(repeatExactFailedRetry.body.restore.result.failed, []);

    const repeated = await requestJson(
      host.baseUrl,
      "/sessions/restore-previous",
      { method: "POST", token: host.token }
    );
    assert.equal(repeated.status, 200, JSON.stringify(repeated.body));
    assert.equal(repeated.body.restore.result.restored.length, 0);
    assert.equal(
      repeated.body.restore.result.skipped.some(
        (entry) => entry.session_id === retainedId && entry.reason === "already_live"
      ),
      true
    );
    assert.equal(repeated.body.restore.prompt_replay, false);
    assert.equal(repeated.body.restore.terminal_command_replay, false);
    const finalSessions = await readSessions(host);
    assert.deepEqual(
      finalSessions.sessions.map((session) => session.sessionId),
      [retainedId]
    );
    assert.equal(
      new Set(finalSessions.sessions.map((session) => session.sessionId)).size,
      1
    );
    const finalDesired = JSON.parse(readFileSync(desiredStatePath(), "utf8"));
    // P361 S2: the missing-folder record left the restore list after one restore.
    assert.equal(new Set(finalDesired.sessions.map((entry) => entry.session_id)).size, 3);
    assert.equal(
      finalDesired.sessions.some((entry) => entry.session_id === "p201-a2-missing-folder"),
      false
    );
    assert.equal(
      finalDesired.sessions.some((entry) => entry.session_id === stoppedId),
      false
    );
  } finally {
    if (host) {
      try {
        await stopHost(host, "SIGTERM", "terminal_cleanup");
      } catch {
        host.child.kill("SIGKILL");
      }
    }
    await assertPortReleased(port);
    rmSync(testRoot, { recursive: true, force: true });
    assert.equal(existsSync(testRoot), false);
    console.log(
      `P201_A2_PROCESS_RECEIPT ${JSON.stringify({
        node: process.execPath,
        stack: stackName,
        port,
        protected_ports_reached: false,
        config_dir: configDir,
        config_removed: true,
        port_released: true,
        physical_reboot: false,
        scheduled_reboot: false,
        processes: processReceipts,
      })}`
    );
  }
});
