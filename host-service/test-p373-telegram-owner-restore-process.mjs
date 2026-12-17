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
import { fileURLToPath } from "node:url";

const __dirname = dirname(fileURLToPath(import.meta.url));
const repositoryRoot = join(__dirname, "..");
const testRoot = mkdtempSync(join(tmpdir(), "oysterun-p373-a2-process-"));
const configDir = join(testRoot, "config");
const homeDir = join(testRoot, "home");
const agentRoot = join(testRoot, "projects", "p373-a2-agent-root");
const agentFolder = join(agentRoot, "live-agent");
const missingAgentFolder = join(agentRoot, "missing-agent");
const matrixPath = join(configDir, "matrix", "homeserver.sqlite");
const desiredStatePath = () =>
  hostStoragePath(configDir, "desired-open-sessions.json");
const hostConfigPath = () => hostStoragePath(configDir, "config.json");
const dashboardPassword = "p373-a2-test-password";
const stackName = "p373-a2-process-boundary";
const processReceipts = [];
mkdirSync(agentFolder, { recursive: true });
mkdirSync(homeDir, { recursive: true });
mkdirSync(join(agentFolder, ".oysterun"), { recursive: true });
writeFileSync(
  join(agentFolder, ".oysterun/config.json"),
  JSON.stringify({ telegram: { enabled: true } })
);
writeFileSync(
  join(agentFolder, ".oysterun/local.json"),
  JSON.stringify({
    telegram: { bot_token: "p373-fake-token-never-real", allowed_users: ["."] },
  })
);

const originalConfigDir = process.env.OYSTERUN_CONFIG_DIR;
process.env.OYSTERUN_CONFIG_DIR = configDir;
const { writeConfig } = await import(`./config.mjs?p373a2=${Date.now()}`);
const { hashDashboardPassword } = await import(
  `./dashboard-password.mjs?p373a2=${Date.now()}`
);
const { DesiredOpenSessionStateOwner } = await import(
  `./desired-open-session-state.mjs?p373a2=${Date.now()}`
);
const { SessionManager } = await import(
  `./session-manager.mjs?p373a2=${Date.now()}`
);
writeConfig({
  dashboard_user: "admin",
  dashboard_password_hash: hashDashboardPassword(dashboardPassword),
  default_browse_path: agentRoot,
  debug_fixture_provider_enabled: true,
  debug_telegram_mock_enabled: true,
  device_id: "p373-a2-boundary-host",
  device_token: "p373-a2-boundary-device-token",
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
        server.close((error) =>
          error ? reject(error) : resolve(address.port)
        );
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
    host.child.once("exit", (code, exitSignal) =>
      resolve({ code, exitSignal })
    );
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

async function startFixtureSession(host, suffix) {
  const response = await requestJson(host.baseUrl, "/session/start", {
    method: "POST",
    token: host.token,
    body: {
      agent_id: `p373-a2-agent-${suffix}`,
      agent_folder: agentFolder,
      session_name: `P373 A2 ${suffix}`,
      provider: "debug-fixture",
      model: "0.5s",
      permission_mode: "default",
      telegram_enabled: true,
      telegram_bot_token: "p373-fake-token-never-real",
      telegram_allowed_users: ["."],
    },
  });
  assert.equal(response.status, 200, JSON.stringify(response.body));
  assert.equal(typeof response.body.session_id, "string");
  return response.body.session_id;
}

async function assertOwner(host, ownerId, otherId) {
  return waitFor("Telegram owner restored", async () => {
    const rows = (await readSessions(host)).sessions;
    const owner = rows.find((r) => r.sessionId === ownerId);
    const other = rows.find((r) => r.sessionId === otherId);
    if (!owner?.telegram_runtime?.listening || !other)
      throw new Error(
        JSON.stringify(
          rows.map((r) => ({ id: r.sessionId, runtime: r.telegram_runtime }))
        )
      );
    assert.equal(owner.telegram_runtime.adapter_kind, "mock");
    assert.equal(other.telegram_runtime.listening, false);
    assert.equal(other.telegram_runtime.owner_session_id, ownerId);
    return true;
  });
}

test("P373 first-start mock and original owner survive plain restart, stop/start and crash", async () => {
  const port = await reserveAllowedPort();
  let host;
  try {
    host = await startHost(port, "first");
    const a = await startFixtureSession(host, "owner");
    const b = await startFixtureSession(host, "sibling");
    await assertOwner(host, a, b);
    for (const [label, signal] of [
      ["plain restart", "SIGTERM"],
      ["stop/start", "SIGTERM"],
      ["crash", "SIGKILL"],
    ]) {
      const before = JSON.parse(readFileSync(desiredStatePath(), "utf8"));
      assert.equal(before.telegram.owners[0].session_id, a);
      assert.equal(
        JSON.stringify(before.telegram).includes("p373-fake-token"),
        false
      );
      await stopHost(host, signal, label);
      const stopped = JSON.parse(readFileSync(desiredStatePath(), "utf8"));
      assert.deepEqual(stopped.telegram, before.telegram);
      host = await startHost(port, label);
      await waitForSessionIds(host, [a, b], label);
      await assertOwner(host, a, b);
    }
    // Transfer ownership to the second Session, then restore that choice.
    for (const [id, enabled] of [
      [a, false],
      [b, true],
    ]) {
      const response = await requestJson(
        host.baseUrl,
        "/session/profile-config",
        {
          method: "PATCH",
          token: host.token,
          body: { session_id: id, telegram_enabled: enabled },
        }
      );
      assert.equal(response.status, 200, JSON.stringify(response.body));
    }
    await waitFor("second owner", async () => {
      const rows = (await readSessions(host)).sessions;
      return rows.find((r) => r.sessionId === b)?.telegram_runtime.listening;
    });
    await stopHost(host, "SIGKILL", "role swap crash");
    host = await startHost(port, "role swap restore");
    await assertOwner(host, b, a);
    // Old files retain the old conservative ambiguity behavior, without migration.
    await stopHost(host, "SIGTERM", "legacy setup");
    const legacy = JSON.parse(readFileSync(desiredStatePath(), "utf8"));
    delete legacy.telegram;
    writeFileSync(desiredStatePath(), JSON.stringify(legacy));
    host = await startHost(port, "legacy");
    await waitForSessionIds(host, [a, b], "legacy sessions");
    await waitFor("legacy ambiguity", async () => {
      const rows = (await readSessions(host)).sessions;
      return rows.every(
        (r) =>
          !r.telegram_runtime.listening &&
          r.telegram_runtime.restoration?.status ===
            "telegram_owner_reselection_required"
      );
    });
  } finally {
    if (host) await stopHost(host, "SIGKILL", "cleanup");
    rmSync(testRoot, { recursive: true, force: true });
  }
});
