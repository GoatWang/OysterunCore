// P365 on a real Host process: boot, manual and planned-restart restore passes
// all write the one restore log (host-restart-restore-<ts>.log) with a line per
// Session, and each line joins the Session's [provider-startup] lines by
// attempt_id. History Start writes its own start line with an attempt id.
// P452: the production-isolation guard runs before any Host module is imported.
import "./production-isolation-test-guard.mjs";
import test from "node:test";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync } from "node:fs";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const here = dirname(fileURLToPath(import.meta.url));
const root = mkdtempSync(join(tmpdir(), "oysterun-p365-http-"));
const configDir = join(root, "config");
const browseRoot = join(root, "agents");
const folder = join(browseRoot, "p365");
const password = "p365-test-password";
const stack = "p365test";
mkdirSync(folder, { recursive: true });

const originalConfigDir = process.env.OYSTERUN_CONFIG_DIR;
process.env.OYSTERUN_CONFIG_DIR = configDir;
const { writeConfig } = await import(`./config.mjs?p365=${Date.now()}`);
const { hashDashboardPassword } = await import(`./dashboard-password.mjs?p365=${Date.now()}`);
const { hostStorageArea, hostStoragePath } = await import(`./storage-layout.mjs?p365=${Date.now()}`);
const { prepareHostRestartRestoreState } = await import(`./restart-restore-state.mjs?p365=${Date.now()}`);
writeConfig({
  dashboard_user: "admin",
  dashboard_password_hash: hashDashboardPassword(password),
  default_browse_path: browseRoot,
  debug_fixture_provider_enabled: true,
  restore_previous_sessions_after_restart: true,
  device_id: "p365-http-host",
  device_token: "p365-boundary-credential",
  cloud_registration_state: "registered",
});
if (originalConfigDir === undefined) delete process.env.OYSTERUN_CONFIG_DIR;
else process.env.OYSTERUN_CONFIG_DIR = originalConfigDir;

const port = await new Promise((resolve, reject) => {
  const server = createServer();
  server.once("error", reject);
  server.listen(0, "127.0.0.1", () => {
    const { port: chosen } = server.address();
    server.close((error) => (error ? reject(error) : resolve(chosen)));
  });
});
const base = `http://127.0.0.1:${port}`;
const childEnv = { ...process.env };
for (const key of Object.keys(childEnv)) if (key.startsWith("OYSTERUN_")) delete childEnv[key];
Object.assign(childEnv, {
  HOME: root,
  OYSTERUN_CONFIG_DIR: configDir,
  OYSTERUN_PORT: String(port),
  OYSTERUN_BOUNDARY_TEST: "1",
  OYSTERUN_REPO_ROOT: join(here, ".."),
  OYSTERUN_ROUTEC_STACK_NAME: stack,
  OYSTERUN_ROUTEC_MATRIX_STORAGE_PATH: join(root, "matrix", "homeserver.db"),
  OYSTERUN_ROUTEC_MATRIX_MEDIA_ROOT: join(root, "matrix", "media"),
});

const waitFor = async (label, read, timeoutMs = 30_000) => {
  const deadline = Date.now() + timeoutMs;
  let lastError;
  while (Date.now() < deadline) {
    try {
      const value = await read();
      if (value) return value;
    } catch (error) {
      lastError = error;
    }
    await new Promise((resolve) => setTimeout(resolve, 50));
  }
  throw new Error(`${label} timed out${lastError ? `: ${lastError.message}` : ""}`);
};

let host = null;
const allStartupLines = [];
async function startHost() {
  const logs = [];
  const child = spawn(process.execPath, ["server.mjs"], {
    cwd: here,
    env: childEnv,
    stdio: ["ignore", "pipe", "pipe"],
  });
  let buffered = "";
  child.stdout.on("data", (chunk) => logs.push(chunk.toString()));
  child.stderr.on("data", (chunk) => {
    const text = chunk.toString();
    logs.push(text);
    buffered += text;
    const lines = buffered.split("\n");
    buffered = lines.pop();
    for (const line of lines) {
      const at = line.indexOf("[provider-startup] ");
      if (at >= 0) allStartupLines.push(JSON.parse(line.slice(at + "[provider-startup] ".length)));
    }
  });
  host = { child, logs, token: null };
  await waitFor("Host health", async () => (await fetch(`${base}/health`)).ok);
  const login = await request("/auth/login", { method: "POST", body: { password } });
  assert.equal(login.status, 200, JSON.stringify(login.body));
  host.token = login.body.token;
}
async function stopHost() {
  if (!host) return;
  const { child } = host;
  host = null;
  child.kill("SIGTERM");
  await new Promise((resolve) => {
    const timer = setTimeout(() => {
      child.kill("SIGKILL");
      resolve();
    }, 10_000);
    child.once("exit", () => {
      clearTimeout(timer);
      resolve();
    });
  });
}
async function request(path, { method = "GET", body } = {}) {
  const response = await fetch(`${base}${path}`, {
    method,
    headers: {
      ...(host?.token ? { Authorization: `Bearer ${host.token}` } : {}),
      ...(body ? { "Content-Type": "application/json" } : {}),
    },
    body: body ? JSON.stringify(body) : undefined,
  });
  return { status: response.status, body: await response.json() };
}
const startPayload = (name) => ({
  agent_id: `${name}-agent`,
  agent_folder: folder,
  session_name: name,
  provider: "debug-fixture",
  model: "0.5s",
  permission_mode: "default",
});
const liveIds = async () => (await request("/sessions")).body.sessions.map((s) => s.sessionId);
const restoreStatus = async () => (await request("/dev/preferences")).body.desired_open_restore;
const operationsDir = () => hostStorageArea(configDir, "operations");
const restoreLogs = () =>
  existsSync(operationsDir())
    ? readdirSync(operationsDir()).filter((name) => /^host-restart-restore-.*\.log$/.test(name))
    : [];
function parseRestoreLog(path) {
  const text = readFileSync(path, "utf-8");
  const lines = text.split("\n");
  const sessions = lines
    .filter((line) => line.startsWith("[host-restart-restore] session "))
    .map((line) => JSON.parse(line.slice("[host-restart-restore] session ".length)));
  return { text, lines, sessions };
}
function assertJoinedToStartupLines(sessionLine, { restoreId, trigger, phase }) {
  assert.ok(sessionLine.attempt_id, JSON.stringify(sessionLine));
  const attempt = allStartupLines.filter((line) => line.attempt_id === sessionLine.attempt_id);
  const start = attempt.find((line) => line.event === "session_start_request");
  const ready = attempt.find((line) => line.event === "session_ready");
  assert.ok(start, `start line for ${sessionLine.attempt_id}`);
  assert.equal(start.phase, phase);
  assert.equal(start.restore_id, restoreId);
  assert.equal(start.restore_trigger, trigger);
  assert.equal(start.session_id, sessionLine.session_id);
  assert.ok(ready, `ready line for ${sessionLine.attempt_id}`);
  assert.equal(ready.restore_id, restoreId);
  assert.equal(ready.readiness_stage_timings.process_spawn.success, true);
  assert.deepEqual(sessionLine.readiness_stage_timings, ready.readiness_stage_timings);
}

test.after(async () => {
  await stopHost();
  rmSync(root, { recursive: true, force: true });
});

test("P365 restore log on a real Host", async (t) => {
  const ids = [];
  try {
    await startHost();
    for (const name of ["p365-a", "p365-b"]) {
      const started = await request("/session/start", { method: "POST", body: startPayload(name) });
      assert.equal(started.status, 200, JSON.stringify(started.body));
      ids.push(started.body.session_id);
    }
    await waitFor("Sessions live", async () => {
      const live = await liveIds();
      return ids.every((id) => live.includes(id));
    });
    await stopHost();

    let bootLogName;
    await t.test("boot restore writes header, a line per Session and a summary", async () => {
      const before = new Set(restoreLogs());
      await startHost();
      const status = await waitFor("boot pass", async () => {
        const value = await restoreStatus();
        return value.trigger === "host_boot" && value.running === false && value.completed_at ? value : null;
      });
      bootLogName = restoreLogs().find((name) => !before.has(name));
      assert.ok(bootLogName, "a new restore log for the boot pass");
      assert.equal(status.log_path, join(operationsDir(), bootLogName));
      const log = parseRestoreLog(status.log_path);
      assert.equal(log.lines[0], `[host-restart-restore] started ${status.reconciliation_id}`);
      assert.ok(log.lines.includes("trigger=host_boot"));
      assert.ok(log.lines.includes(`stack=${stack}`));
      assert.match(log.text, /^os_uptime_s=\d+$/m);
      assert.match(log.text, /^host_uptime_s=\d+$/m);
      assert.deepEqual(log.sessions.map((s) => s.session_id).sort(), [...ids].sort());
      for (const line of log.sessions) {
        assert.equal(line.outcome, "ready");
        assert.ok(line.queued_at && line.started_at && line.settled_at);
        assert.ok(Number.isFinite(line.queue_wait_ms) && Number.isFinite(line.restore_ms));
        assertJoinedToStartupLines(line, {
          restoreId: status.reconciliation_id,
          trigger: "host_boot",
          phase: "restore",
        });
      }
      assert.ok(log.lines.includes(`[host-restart-restore] completed ${status.reconciliation_id}`));
      assert.ok(log.lines.includes("status=completed"));
      assert.ok(log.lines.includes('counts={"desired":2,"restored":2,"skipped":0,"failed":0}'));
    });

    await t.test("manual Restore previous Sessions writes its own restore log", async () => {
      const manual = await request("/sessions/restore-previous", { method: "POST" });
      assert.equal(manual.status, 200, JSON.stringify(manual.body));
      const log = parseRestoreLog(manual.body.restore.log_path);
      assert.notEqual(manual.body.restore.log_path, join(operationsDir(), bootLogName));
      assert.ok(log.lines.includes("trigger=manual_restore_previous_sessions"));
      assert.deepEqual(
        log.sessions.map((s) => [s.outcome, s.reason, s.attempt_id]),
        [["skipped", "already_live", null], ["skipped", "already_live", null]]
      );
      assert.ok(log.lines.includes('counts={"desired":2,"restored":0,"skipped":2,"failed":0}'));
    });

    await t.test("History Start writes a start line with an attempt id", async () => {
      const target = ids[1];
      const stopped = await request("/session/stop", { method: "POST", body: { session_id: target } });
      assert.equal(stopped.status, 200, JSON.stringify(stopped.body));
      await waitFor("stopped", async () => !(await liveIds()).includes(target));
      const resumed = await request("/session/resume", {
        method: "POST",
        body: { ...startPayload("p365-b"), session_id: target, source_session_id: target },
      });
      assert.equal(resumed.status, 200, JSON.stringify(resumed.body));
      const start = await waitFor("history start line", () =>
        allStartupLines.find((line) => line.phase === "history_start" && line.session_id === target)
      );
      assert.equal(start.restore_trigger, "history_start");
      assert.equal(start.restore_id, null);
      const ready = await waitFor("history ready line", () =>
        allStartupLines.find((line) => line.event === "session_ready" && line.attempt_id === start.attempt_id)
      );
      assert.equal(ready.readiness_stage_timings.process_spawn.success, true);
    });

    await t.test("planned restart appends a line per Session to its log", async () => {
      await waitFor("both live again", async () => {
        const live = await liveIds();
        return ids.every((id) => live.includes(id));
      });
      await stopHost();
      const desired = JSON.parse(readFileSync(hostStoragePath(configDir, "desired-open-sessions.json"), "utf-8"));
      const plannedLogPath = join(operationsDir(), "host-restart-restore-p365-planned.log");
      const transaction = prepareHostRestartRestoreState({
        configDir,
        stackName: stack,
        trigger: "p365_test_restart",
        runtimeSnapshot: {
          sessions: desired.sessions.map((record) => ({
            ...record,
            alive_before_restart: true,
            ready_before_restart: true,
          })),
        },
        operationLogPath: plannedLogPath,
      });
      await startHost();
      const log = await waitFor("planned per-Session lines", () => {
        if (!existsSync(plannedLogPath)) return null;
        const parsed = parseRestoreLog(plannedLogPath);
        return parsed.sessions.length >= 2 && parsed.text.includes("consumed") ? parsed : null;
      });
      assert.ok(log.lines.includes(`[host-restart-restore] consumed ${transaction.restart_id}`));
      assert.deepEqual(log.sessions.map((s) => s.session_id).sort(), [...ids].sort());
      for (const line of log.sessions) {
        assert.equal(line.outcome, "ready");
        assert.equal(line.queue_wait_ms, Date.parse(line.started_at) - Date.parse(line.queued_at));
        assert.ok(line.queue_wait_ms >= 0);
        assertJoinedToStartupLines(line, {
          restoreId: transaction.restart_id,
          trigger: "p365_test_restart",
          phase: "restore",
        });
      }
    });
  } catch (error) {
    error.message = `${error.message}\nHost logs:\n${(host?.logs || []).join("").slice(-6000)}`;
    throw error;
  }
});
