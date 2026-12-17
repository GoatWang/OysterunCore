// P583: after a plain Host start (a service start, a reboot or a crash; not the Host Preferences restart) a restored
// Session's Loops run again without anyone opening its Loop page. Before, the Loop tick only saw Loop state that a Loop
// page call had loaded, so the Loops stayed idle. A disabled Loop stays disabled and a stopped Session's Loops do not
// start. Real Host processes on the same stored state, debug-fixture Sessions, no browser and no Loop page call after the
// restart.
// P452: the production-isolation guard runs before any Host module is imported.
import "./production-isolation-test-guard.mjs";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import Database from "better-sqlite3";

const __dirname = dirname(fileURLToPath(import.meta.url));
const testRoot = mkdtempSync(join(tmpdir(), "oysterun-p583-"));
const configDir = join(testRoot, "config");
const browseRoot = join(testRoot, "agents");
mkdirSync(browseRoot, { recursive: true });
const password = "p583-loop-password";

const originalConfigDir = process.env.OYSTERUN_CONFIG_DIR;
process.env.OYSTERUN_CONFIG_DIR = configDir;
const { writeConfig } = await import(`./config.mjs?p583=${Date.now()}`);
const { hashDashboardPassword } = await import(`./dashboard-password.mjs?p583=${Date.now()}`);
const { getRouteCMatrixSQLiteStoragePath } = await import("./routec-matrix-sqlite-store.mjs");
writeConfig({
  dashboard_user: "admin",
  dashboard_password_hash: hashDashboardPassword(password),
  default_browse_path: browseRoot,
  device_id: "p583-loop-host",
  device_token: ["p583", "loop", "credential"].join("-"),
  cloud_registration_state: "registered",
  debug_fixture_provider_enabled: true,
});
if (originalConfigDir === undefined) delete process.env.OYSTERUN_CONFIG_DIR;
else process.env.OYSTERUN_CONFIG_DIR = originalConfigDir;
const matrixJsonPath = join(configDir, "matrix", "homeserver.db");

const port = await new Promise((resolve, reject) => {
  const server = createServer();
  server.once("error", reject);
  server.listen(0, "127.0.0.1", () => {
    const { port: free } = server.address();
    server.close((err) => (err ? reject(err) : resolve(free)));
  });
});
assert.notEqual(port, 8802);
const baseUrl = `http://127.0.0.1:${port}`;

async function waitFor(label, fn, timeoutMs = 30_000) {
  const deadline = Date.now() + timeoutMs;
  let lastError = null;
  while (Date.now() < deadline) {
    try {
      const value = await fn();
      if (value) return value;
    } catch (err) {
      lastError = err;
    }
    await new Promise((resolve) => setTimeout(resolve, 200));
  }
  throw new Error(`Timed out waiting for ${label}${lastError ? `: ${lastError.message}` : ""}`);
}
async function requestJson(path, { method = "GET", token, body } = {}) {
  const response = await fetch(`${baseUrl}${path}`, {
    method,
    headers: { ...(token ? { Authorization: `Bearer ${token}` } : {}), ...(body ? { "Content-Type": "application/json" } : {}) },
    body: body ? JSON.stringify(body) : undefined,
  });
  return { status: response.status, body: await response.json().catch(() => ({})) };
}
// "Oysterun Loop executed." rows of one Session (each Loop run writes one).
function loopRuns(sessionId) {
  const db = new Database(getRouteCMatrixSQLiteStoragePath(matrixJsonPath), { readonly: true, fileMustExist: true });
  try {
    return db.prepare(`SELECT content_json FROM matrix_events WHERE type = 'm.room.message'
      AND json_extract(content_json, '$."org.oysterun.semantic.v1".host_session_id') = ?`).all(sessionId)
      .filter((row) => String(JSON.parse(row.content_json).body || "").startsWith("Oysterun Loop executed.")).length;
  } finally {
    db.close();
  }
}

let host = null;
async function startHost() {
  const childEnv = { ...process.env };
  for (const key of Object.keys(childEnv)) if (key.startsWith("OYSTERUN_")) delete childEnv[key];
  Object.assign(childEnv, {
    HOME: testRoot,
    CODEX_HOME: join(testRoot, ".codex"),
    OYSTERUN_CONFIG_DIR: configDir,
    OYSTERUN_PORT: String(port),
    OYSTERUN_ROUTEC_MATRIX_STORAGE_PATH: matrixJsonPath,
    OYSTERUN_ROUTEC_MATRIX_MEDIA_ROOT: join(configDir, "matrix", "media"),
    OYSTERUN_BOUNDARY_TEST: "1",
    OYSTERUN_REPO_ROOT: join(__dirname, ".."),
  });
  host = spawn(process.execPath, ["server.mjs"], { cwd: __dirname, env: childEnv, stdio: ["ignore", "ignore", "ignore"] });
  await waitFor("Host health", async () => (await fetch(`${baseUrl}/health`)).ok);
  const login = await requestJson("/auth/login", { method: "POST", body: { username: "admin", password } });
  assert.equal(login.status, 200, JSON.stringify(login.body));
  return login.body.token;
}
async function stopHost() {
  if (!host || host.exitCode !== null) return;
  const exited = new Promise((resolve) => host.once("exit", resolve));
  host.kill("SIGTERM");
  await exited;
}

test("after a plain Host start a restored Session's Loop runs without its Loop page; disabled and stopped stay idle", async () => {
  try {
    let token = await startHost();
    const start = async (name) => {
      const folder = join(browseRoot, name);
      mkdirSync(folder, { recursive: true });
      const started = await requestJson("/session/start", { method: "POST", token, body: {
        agent_id: `p583-${name}`, agent_folder: folder, session_name: `P583 ${name}`, provider: "debug-fixture",
        model: "1s", permission_mode: "default" } });
      assert.equal(started.status, 200, JSON.stringify(started.body));
      return started.body.session_id;
    };
    const loop = async (sessionId, enabled) => {
      const created = await requestJson("/session/loops", { method: "POST", token, body: {
        session_id: sessionId, interval: "10s", command_text: `P583 loop ${enabled ? "on" : "off"}`, enabled } });
      assert.equal(created.status, 201, JSON.stringify(created.body));
    };
    const live = await start("live");
    const disabled = await start("disabled");
    const stopped = await start("stopped");
    await loop(live, true);
    await loop(disabled, false);
    await loop(stopped, true);
    // The enabled Loops run before the restart (the Loop state is loaded by the Loop calls above).
    await waitFor("the live Session's Loop runs before the restart", async () => loopRuns(live) >= 1, 60_000);
    const stop = await requestJson("/session/stop", { method: "POST", token, body: { session_id: stopped } });
    assert.equal(stop.status, 200, JSON.stringify(stop.body));
    const stoppedRunsBefore = loopRuns(stopped);

    // A plain Host start on the same stored state; nothing reads or edits any Loop afterwards.
    await stopHost();
    const liveRunsBefore = loopRuns(live);
    token = await startHost();
    await waitFor("the live Session is restored", async () =>
      (await requestJson(`/session/snapshot?session_id=${encodeURIComponent(live)}`, { token })).status === 200, 60_000);
    await waitFor("the live Session's Loop runs again after the Host start", async () => loopRuns(live) > liveRunsBefore, 90_000);

    assert.equal(loopRuns(disabled), 0, "a disabled Loop stays disabled");
    assert.equal(loopRuns(stopped), stoppedRunsBefore, "a stopped Session's Loops do not start");
  } finally {
    await stopHost();
    rmSync(testRoot, { recursive: true, force: true });
  }
});
