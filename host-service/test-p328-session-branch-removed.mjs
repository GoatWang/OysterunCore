// P328: Session Branch (branch-resume) is removed. Old callers of the removed
// Host routes and CLI action get an explicit error, nothing is created or
// written, and same-session Resume keeps working.
// P452: the production-isolation guard runs before any Host module is imported.
import "./production-isolation-test-guard.mjs";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import Database from "better-sqlite3";
import {
  PRODUCT_CLI_USAGE,
  dispatchProductCommand,
} from "./cli/product-cli.mjs";

const __dirname = dirname(fileURLToPath(import.meta.url));
const testRoot = mkdtempSync(join(tmpdir(), "oysterun-p328-"));
const configDir = join(testRoot, "config");
const browseRoot = join(testRoot, "agents");
const agentFolder = join(browseRoot, "p328-agent");
const matrixLegacyPath = join(configDir, "matrix", "homeserver.db");
const matrixPath = join(configDir, "matrix", "homeserver.sqlite");
const dashboardPassword = "p328-test-password";
mkdirSync(agentFolder, { recursive: true });

const originalConfigDir = process.env.OYSTERUN_CONFIG_DIR;
process.env.OYSTERUN_CONFIG_DIR = configDir;
const { writeConfig } = await import(`./config.mjs?p328=${Date.now()}`);
const { hashDashboardPassword } = await import(
  `./dashboard-password.mjs?p328=${Date.now()}`
);
writeConfig({
  dashboard_user: "admin",
  dashboard_password_hash: hashDashboardPassword(dashboardPassword),
  default_browse_path: browseRoot,
  debug_fixture_provider_enabled: true,
  device_id: "p328-boundary-host",
  device_token: ["p328", "boundary", "credential"].join("-"),
  cloud_registration_state: "registered",
});
if (originalConfigDir === undefined) delete process.env.OYSTERUN_CONFIG_DIR;
else process.env.OYSTERUN_CONFIG_DIR = originalConfigDir;

async function reservePort() {
  return await new Promise((resolve, reject) => {
    const server = createServer();
    server.once("error", reject);
    server.listen(0, "127.0.0.1", () => {
      const { port } = server.address();
      server.close((err) => (err ? reject(err) : resolve(port)));
    });
  });
}

async function waitFor(label, fn, timeoutMs = 15_000) {
  const deadline = Date.now() + timeoutMs;
  let lastError = null;
  while (Date.now() < deadline) {
    try {
      const value = await fn();
      if (value) return value;
    } catch (err) {
      lastError = err;
    }
    await new Promise((resolve) => setTimeout(resolve, 25));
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

function matrixCounts(db) {
  return {
    rooms: db.prepare("SELECT COUNT(*) AS n FROM matrix_rooms").get().n,
    events: db.prepare("SELECT COUNT(*) AS n FROM matrix_events").get().n,
  };
}

// CLI: the removed action fails before any Host request.
assert.equal(
  PRODUCT_CLI_USAGE.sessions.some(([action]) => action === "branch-resume"),
  false,
  "CLI usage must not list sessions branch-resume"
);
const cliCalls = [];
await assert.rejects(
  dispatchProductCommand({
    module: "sessions",
    action: "branch-resume",
    rest: [],
    options: {
      host: "https://synthetic.invalid",
      token: "synthetic",
      sessionId: "p328-source",
    },
    env: {},
    fetchFn: async (url) => {
      cliCalls.push(String(url));
      throw new Error("no Host request expected");
    },
  }),
  /unknown sessions action: branch-resume/
);
assert.deepEqual(cliCalls, [], "removed CLI action must not reach the Host");

// React Sessions/Setup source: no Branch entry or branch/copy call remains.
for (const file of [
  "../dev/client/web-chat/src/oysterun/surfaces/sessions/SessionsSurface.tsx",
  "../dev/client/web-chat/src/oysterun/surfaces/sessions/SessionSetupSurface.tsx",
]) {
  const source = readFileSync(join(__dirname, file), "utf8");
  for (const marker of [
    'action: "branch"',
    'label: "Branch"',
    "branch: true",
    '"/sessions/resume"',
    "/sessions/default-name",
    "data-branch-session-id",
  ]) {
    assert.equal(source.includes(marker), false, `${file} still has ${marker}`);
  }
}

const port = await reservePort();
const baseUrl = `http://127.0.0.1:${port}`;
const logs = [];
const childEnv = { ...process.env };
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
  delete childEnv[key];
}
Object.assign(childEnv, {
  HOME: testRoot,
  OYSTERUN_CONFIG_DIR: configDir,
  OYSTERUN_PORT: String(port),
  OYSTERUN_ROUTEC_MATRIX_STORAGE_PATH: matrixLegacyPath,
  OYSTERUN_BOUNDARY_TEST: "1",
  OYSTERUN_REPO_ROOT: join(__dirname, ".."),
});
const child = spawn(process.execPath, ["server.mjs"], {
  cwd: __dirname,
  env: childEnv,
  stdio: ["ignore", "pipe", "pipe"],
});
child.stdout.on("data", (chunk) => logs.push(chunk.toString()));
child.stderr.on("data", (chunk) => logs.push(chunk.toString()));

let db = null;
try {
  await waitFor("P328 test Host health", async () => {
    const response = await fetch(`${baseUrl}/health`);
    return response.ok;
  });
  const login = await requestJson(baseUrl, "/auth/login", {
    method: "POST",
    body: { username: "admin", password: dashboardPassword },
  });
  assert.equal(login.status, 200, JSON.stringify(login.body));
  const token = login.body.token;

  const providers = await requestJson(baseUrl, "/providers", { token });
  assert.equal(providers.status, 200, JSON.stringify(providers.body));
  for (const provider of providers.body.providers) {
    assert.equal(
      Object.hasOwn(provider.capabilities || {}, "fork"),
      false,
      `${provider.id} must not advertise a fork capability`
    );
  }

  const startPayload = {
    agent_id: "p328-agent",
    agent_folder: agentFolder,
    session_name: "P328 source",
    provider: "debug-fixture",
    model: "0.5s",
    permission_mode: "default",
  };
  const start = await requestJson(baseUrl, "/session/start", {
    method: "POST",
    token,
    body: startPayload,
  });
  assert.equal(start.status, 200, JSON.stringify(start.body));
  const sessionId = start.body.session_id;
  const roomId =
    start.body.routec_matrix_binding_materialization?.binding?.matrix_room_id;
  assert.equal(typeof roomId, "string", JSON.stringify(start.body));
  const send = await requestJson(baseUrl, "/session/send", {
    method: "POST",
    token,
    body: { session_id: sessionId, text: "P328 source message", nickname: "Owner" },
  });
  assert.equal(send.status, 200, JSON.stringify(send.body));
  await waitFor("P328 Matrix SQLite file", () => existsSync(matrixPath));
  db = new Database(matrixPath, { readonly: true });
  await waitFor("P328 source reply commit", () =>
    db
      .prepare(
        "SELECT 1 FROM matrix_events WHERE room_id = ? AND content_json LIKE ? LIMIT 1"
      )
      .get(roomId, "%P33 Fake echo: P328 source message%")
  );
  const stop = await requestJson(baseUrl, "/session/stop", {
    method: "POST",
    token,
    body: { session_id: sessionId },
  });
  assert.equal(stop.status, 200, JSON.stringify(stop.body));
  await waitFor("P328 source in history", async () => {
    const history = await requestJson(baseUrl, "/sessions/history", { token });
    return history.body.sessions?.some((entry) => entry.session_id === sessionId);
  });

  const historyBefore = await requestJson(baseUrl, "/sessions/history", { token });
  const liveBefore = await requestJson(baseUrl, "/sessions", { token });
  const matrixBefore = matrixCounts(db);

  // Removed Host routes: explicit error, no Session, no Matrix write.
  const branchResume = await requestJson(baseUrl, "/sessions/resume", {
    method: "POST",
    token,
    body: { ...startPayload, source_session_id: sessionId },
  });
  assert.equal(branchResume.status, 404, JSON.stringify(branchResume.body));
  assert.equal(branchResume.body.error, "Not found");
  const defaultName = await requestJson(
    baseUrl,
    `/sessions/default-name?agent_id=p328-agent&mode=branch&source_session_id=${sessionId}`,
    { token }
  );
  assert.equal(defaultName.status, 404, JSON.stringify(defaultName.body));
  assert.equal(defaultName.body.error, "Not found");
  const branchPreview = await requestJson(
    baseUrl,
    `/routec/matrix/session-transcript-preview?session_id=${sessionId}&mode=branch&limit=5`,
    { token }
  );
  assert.equal(branchPreview.status, 400, JSON.stringify(branchPreview.body));
  assert.equal(branchPreview.body.error_code, "invalid_mode");

  const historyAfter = await requestJson(baseUrl, "/sessions/history", { token });
  const liveAfter = await requestJson(baseUrl, "/sessions", { token });
  assert.deepEqual(
    historyAfter.body.sessions.map((entry) => entry.session_id),
    historyBefore.body.sessions.map((entry) => entry.session_id),
    "removed routes must not add a History Session"
  );
  assert.deepEqual(
    liveAfter.body.sessions.map((entry) => entry.sessionId),
    liveBefore.body.sessions.map((entry) => entry.sessionId),
    "removed routes must not start a Session"
  );
  assert.deepEqual(matrixCounts(db), matrixBefore, "removed routes must not write Matrix");

  // Same-session Resume keeps the Session identity and its room.
  const resume = await requestJson(baseUrl, "/session/resume", {
    method: "POST",
    token,
    body: { ...startPayload, session_id: sessionId, source_session_id: sessionId },
  });
  assert.equal(resume.status, 200, JSON.stringify(resume.body));
  assert.equal(resume.body.session_id, sessionId);
  assert.equal(resume.body.matrix_room_id, roomId);
  assert.equal(matrixCounts(db).rooms, matrixBefore.rooms, "Resume must not create a room");
  await requestJson(baseUrl, "/session/stop", {
    method: "POST",
    token,
    body: { session_id: sessionId },
  });
  console.log("P328 Session Branch removal tests PASS");
} catch (err) {
  console.error(logs.join("").slice(-4000));
  throw err;
} finally {
  db?.close();
  child.kill("SIGTERM");
  await new Promise((resolve) => child.once("exit", resolve));
  rmSync(testRoot, { recursive: true, force: true });
}
