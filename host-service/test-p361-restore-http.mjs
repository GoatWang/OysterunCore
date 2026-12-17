// P361 E3 + S2 on a real Host process:
// - E3: starting and stopping a Session sends no session-state report to
//   Cloud. Every non-local fetch is answered by a preload stub and logged,
//   so no request leaves this machine.
// - S2: a Session whose AgentFolder is deleted fails once with
//   agent_folder_missing, leaves the restore list, keeps its History row, and
//   is not listed at the next boot.
// P452: the production-isolation guard runs before any Host module is imported.
import "./production-isolation-test-guard.mjs";
import test from "node:test";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import {
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const here = dirname(fileURLToPath(import.meta.url));
const root = mkdtempSync(join(tmpdir(), "oysterun-p361-http-"));
const configDir = join(root, "config");
const browseRoot = join(root, "agents");
const keptFolder = join(browseRoot, "kept");
const deletedFolder = join(browseRoot, "deleted");
const cloudLog = join(root, "cloud-requests.log");
const preloadPath = join(root, "stub-cloud-fetch.mjs");
const password = "p361-test-password";
mkdirSync(keptFolder, { recursive: true });
mkdirSync(deletedFolder, { recursive: true });
writeFileSync(cloudLog, "");
writeFileSync(
  preloadPath,
  `import { appendFileSync } from "node:fs";
const original = globalThis.fetch;
globalThis.fetch = async (input, init = {}) => {
  const url = new URL(typeof input === "string" ? input : input.url);
  if (["127.0.0.1", "localhost", "[::1]"].includes(url.hostname)) return original(input, init);
  appendFileSync(process.env.P361_CLOUD_LOG, JSON.stringify({ method: init.method || "GET", path: url.pathname }) + "\\n");
  return new Response(JSON.stringify({ detail: "p361 stub" }), { status: 404, headers: { "Content-Type": "application/json" } });
};
`
);

const originalConfigDir = process.env.OYSTERUN_CONFIG_DIR;
process.env.OYSTERUN_CONFIG_DIR = configDir;
const { writeConfig } = await import(`./config.mjs?p361=${Date.now()}`);
const { hashDashboardPassword } = await import(
  `./dashboard-password.mjs?p361=${Date.now()}`
);
const { hostStoragePath } = await import(`./storage-layout.mjs?p361=${Date.now()}`);
writeConfig({
  dashboard_user: "admin",
  dashboard_password_hash: hashDashboardPassword(password),
  default_browse_path: browseRoot,
  debug_fixture_provider_enabled: true,
  restore_previous_sessions_after_restart: true,
  device_id: "p361-http-host",
  device_token: "p361-boundary-credential",
  cloud_registration_state: "registered",
});
if (originalConfigDir === undefined) delete process.env.OYSTERUN_CONFIG_DIR;
else process.env.OYSTERUN_CONFIG_DIR = originalConfigDir;

const reservePort = () =>
  new Promise((resolve, reject) => {
    const server = createServer();
    server.once("error", reject);
    server.listen(0, "127.0.0.1", () => {
      const address = server.address();
      server.close((error) => (error ? reject(error) : resolve(address.port)));
    });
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

const port = await reservePort();
const base = `http://127.0.0.1:${port}`;
const childEnv = { ...process.env };
for (const key of Object.keys(childEnv)) {
  if (key.startsWith("OYSTERUN_")) delete childEnv[key];
}
Object.assign(childEnv, {
  HOME: root,
  OYSTERUN_CONFIG_DIR: configDir,
  OYSTERUN_PORT: String(port),
  OYSTERUN_BOUNDARY_TEST: "1",
  OYSTERUN_REPO_ROOT: join(here, ".."),
  OYSTERUN_ROUTEC_MATRIX_STORAGE_PATH: join(root, "matrix", "homeserver.db"),
  OYSTERUN_ROUTEC_MATRIX_MEDIA_ROOT: join(root, "matrix", "media"),
  P361_CLOUD_LOG: cloudLog,
});

let host = null;
async function startHost() {
  const logs = [];
  const child = spawn(
    process.execPath,
    ["--import", pathToFileURL(preloadPath).href, "server.mjs"],
    { cwd: here, env: childEnv, stdio: ["ignore", "pipe", "pipe"] }
  );
  child.stdout.on("data", (chunk) => logs.push(chunk.toString()));
  child.stderr.on("data", (chunk) => logs.push(chunk.toString()));
  host = { child, logs, token: null };
  await waitFor("Host health", async () => (await fetch(`${base}/health`)).ok);
  const login = await request("/auth/login", {
    method: "POST",
    body: { password },
  });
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
async function startSession(name, folder) {
  const started = await request("/session/start", {
    method: "POST",
    body: {
      agent_id: `${name}-agent`,
      agent_folder: folder,
      session_name: name,
      provider: "debug-fixture",
      model: "0.5s",
      permission_mode: "default",
    },
  });
  assert.equal(started.status, 200, JSON.stringify(started.body));
  return started.body.session_id;
}
const liveIds = async () =>
  (await request("/sessions")).body.sessions.map((session) => session.sessionId);
const restoreStatus = async () =>
  (await request("/dev/preferences")).body.desired_open_restore;
const cloudRequests = () =>
  readFileSync(cloudLog, "utf-8").split("\n").filter(Boolean).map((line) => JSON.parse(line));

test.after(async () => {
  await stopHost();
  rmSync(root, { recursive: true, force: true });
});

test("P361 E3 and S2 on a real Host", async (t) => {
  let keptId;
  let deletedId;
  try {
    await startHost();

    await t.test("E3: Session start and stop send no session-state report", async () => {
      const before = cloudRequests().length;
      const sessionId = await startSession("p361-e3", keptFolder);
      await waitFor("E3 Session live", async () => (await liveIds()).includes(sessionId));
      const stopped = await request("/session/stop", {
        method: "POST",
        body: { session_id: sessionId },
      });
      assert.equal(stopped.status, 200, JSON.stringify(stopped.body));
      await waitFor("E3 Session stopped", async () => !(await liveIds()).includes(sessionId));
      await new Promise((resolve) => setTimeout(resolve, 500));
      const reports = cloudRequests()
        .slice(before)
        .filter((entry) => entry.path.endsWith("/session-state"));
      assert.deepEqual(reports, []);
    });

    keptId = await startSession("p361-kept", keptFolder);
    deletedId = await startSession("p361-deleted", deletedFolder);
    await waitFor("S2 Sessions live", async () => {
      const ids = await liveIds();
      return ids.includes(keptId) && ids.includes(deletedId);
    });
    await stopHost();
    rmSync(deletedFolder, { recursive: true, force: true });

    await t.test("S2: the first boot reports agent_folder_missing once and drops the record", async () => {
      await startHost();
      try {
      const status = await waitFor("first boot restore", async () => {
        const value = await restoreStatus();
        return value.running === false && value.completed_at ? value : null;
      });
      const deleted = status.sessions.find((entry) => entry.session_id === deletedId);
      assert.equal(deleted.state, "failed");
      assert.equal(deleted.reason, "agent_folder_missing");
      assert.equal(
        status.sessions.find((entry) => entry.session_id === keptId).state,
        "ready"
      );
      await waitFor("kept Session restored", async () => (await liveIds()).includes(keptId));
      const desiredPath = hostStoragePath(configDir, "desired-open-sessions.json");
      const desired = JSON.parse(readFileSync(desiredPath, "utf-8"));
      assert.equal(desired.sessions.some((entry) => entry.session_id === deletedId), false);
      assert.equal(desired.sessions.some((entry) => entry.session_id === keptId), true);
      const history = (await request("/sessions/history")).body.sessions;
      const row = history.find((entry) => entry.session_id === deletedId);
      assert.ok(row, "History keeps the deleted-folder Session");
      assert.equal(row.restore_failed_reason, "agent_folder_missing");
      } finally {
        await stopHost();
      }
    });

    await t.test("S2: the next boot no longer lists it; History keeps it", async () => {
      await startHost();
      try {
      const status = await waitFor("second boot restore", async () => {
        const value = await restoreStatus();
        return value.running === false && value.completed_at ? value : null;
      });
      assert.equal(
        status.sessions.some((entry) => entry.session_id === deletedId),
        false
      );
      assert.equal(status.counts.failed, 0);
      const history = (await request("/sessions/history")).body.sessions;
      assert.ok(history.some((entry) => entry.session_id === deletedId));
      assert.equal(status.counts.restored, 1);
      await waitFor("kept Session restored again", async () => (await liveIds()).includes(keptId));
      } finally {
        await stopHost();
      }
    });
  } catch (error) {
    error.message = `${error.message}\nHost logs:\n${(host?.logs || []).join("").slice(-6000)}`;
    throw error;
  }
});
