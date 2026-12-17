// P559 (release HP B42): Restart of a running Session whose AgentFolder was deleted answered a raw
// "500 ... ENOENT ... lstat <folder>". Like Resume, Restart now checks the folder first and answers with the shared
// explanation (agent_folder_missing); the Session is not touched. A real Host process runs a Codex Session on a fake
// `codex app-server` (as test-p333-restart-keeps-model-http.mjs).
// P452: the production-isolation guard runs before any Host module is imported.
import "./production-isolation-test-guard.mjs";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { chmodSync, mkdirSync, mkdtempSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const __dirname = dirname(fileURLToPath(import.meta.url));
const testRoot = mkdtempSync(join(tmpdir(), "oysterun-p559-"));
const configDir = join(testRoot, "config");
const browseRoot = join(testRoot, "agents");
const agentFolder = join(browseRoot, "p559-agent");
const binDir = join(testRoot, "bin");
const dashboardPassword = "p559-test-password";
mkdirSync(join(agentFolder, ".oysterun"), { recursive: true });
mkdirSync(binDir, { recursive: true });

// Fake `codex app-server`: a thread per thread/start or thread/resume.
const fakeCodex = join(binDir, "codex");
writeFileSync(
  fakeCodex,
  `#!${process.execPath}
if (process.argv[2] !== "app-server") { process.stdout.write("codex-cli 0.163.0\\n"); process.exit(0); }
let buffer = "", threadSeq = 0;
const write = (payload) => process.stdout.write(JSON.stringify(payload) + "\\n");
process.stdin.setEncoding("utf8");
process.stdin.on("data", (chunk) => {
  buffer += chunk;
  const lines = buffer.split("\\n");
  buffer = lines.pop() || "";
  for (const line of lines) {
    if (!line.trim()) continue;
    let message;
    try { message = JSON.parse(line); } catch { continue; }
    if (!message.method || !Object.prototype.hasOwnProperty.call(message, "id")) continue;
    const { id, method, params } = message;
    if (method === "thread/start") write({ jsonrpc: "2.0", id, result: { thread: { id: "p559-thread-" + (++threadSeq) } } });
    else if (method === "thread/resume") write({ jsonrpc: "2.0", id, result: { thread: { id: params.threadId }, initialTurnsPage: { data: [] } } });
    else write({ jsonrpc: "2.0", id, result: method === "model/list" ? { data: [] } : {} });
  }
});
process.stdin.on("end", () => process.exit(0));
`
);
chmodSync(fakeCodex, 0o755);

const originalConfigDir = process.env.OYSTERUN_CONFIG_DIR;
process.env.OYSTERUN_CONFIG_DIR = configDir;
const { writeConfig } = await import(`./config.mjs?p559=${Date.now()}`);
const { hashDashboardPassword } = await import(`./dashboard-password.mjs?p559=${Date.now()}`);
const { writeProviderModelParams } = await import(`./provider-model-params.mjs?p559=${Date.now()}`);
writeConfig({
  dashboard_user: "admin",
  dashboard_password_hash: hashDashboardPassword(dashboardPassword),
  default_browse_path: browseRoot,
  device_id: "p559-boundary-host",
  device_token: ["p559", "boundary", "credential"].join("-"),
  cloud_registration_state: "registered",
  codex_command: fakeCodex,
});
writeProviderModelParams(
  {
    provider_models: {
      codex: { models: [{ id: "gpt-5.5", reasoningEffortOptions: ["low", "high"], defaultReasoningEffort: "high" }] },
    },
  },
  { configDir }
);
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

async function waitFor(label, fn, timeoutMs = 20_000) {
  const deadline = Date.now() + timeoutMs;
  let lastError = null;
  while (Date.now() < deadline) {
    try {
      const value = await fn();
      if (value) return value;
    } catch (err) {
      lastError = err;
    }
    await new Promise((resolve) => setTimeout(resolve, 50));
  }
  throw new Error(`Timed out waiting for ${label}${lastError ? `: ${lastError.message}` : ""}`);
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

const port = await reservePort();
const baseUrl = `http://127.0.0.1:${port}`;
const logs = [];
const childEnv = { ...process.env };
for (const key of Object.keys(childEnv)) {
  if (key.startsWith("OYSTERUN_")) delete childEnv[key];
}
Object.assign(childEnv, {
  PATH: `${binDir}:${process.env.PATH || ""}`,
  HOME: testRoot,
  CODEX_HOME: join(testRoot, ".codex"),
  OYSTERUN_CONFIG_DIR: configDir,
  OYSTERUN_PORT: String(port),
  OYSTERUN_ROUTEC_MATRIX_STORAGE_PATH: join(configDir, "matrix", "homeserver.db"),
  OYSTERUN_ROUTEC_MATRIX_MEDIA_ROOT: join(configDir, "matrix", "media"),
  OYSTERUN_BOUNDARY_TEST: "1",
  OYSTERUN_REPO_ROOT: join(__dirname, ".."),
});
const child = spawn(process.execPath, ["server.mjs"], { cwd: __dirname, env: childEnv, stdio: ["ignore", "pipe", "pipe"] });
child.stdout.on("data", (chunk) => logs.push(chunk.toString()));
child.stderr.on("data", (chunk) => logs.push(chunk.toString()));

try {
  await waitFor("P559 test Host health", async () => (await fetch(`${baseUrl}/health`)).ok);
  const login = await requestJson(baseUrl, "/auth/login", { method: "POST", body: { username: "admin", password: dashboardPassword } });
  assert.equal(login.status, 200, JSON.stringify(login.body));
  const token = login.body.token;

  const start = await requestJson(baseUrl, "/session/start", {
    method: "POST",
    token,
    body: { agent_id: "p559-agent", agent_folder: agentFolder, session_name: "P559 Restart", provider: "codex", model: "gpt-5.5", approval_policy: "never" },
  });
  assert.equal(start.status, 200, `start: ${JSON.stringify(start.body)}`);
  const sessionId = start.body.session_id;
  const status = async () => (await requestJson(baseUrl, `/session/status?session_id=${encodeURIComponent(sessionId)}`, { token })).body;
  const before = await status();

  // The folder is deleted while the Session runs (moved away, so the same path can come back below).
  renameSync(agentFolder, `${agentFolder}-deleted`);
  const refused = await requestJson(baseUrl, "/session/restart", { method: "POST", token, body: { session_id: sessionId } });
  assert.equal(refused.status, 409, `restart with the folder deleted: ${JSON.stringify(refused.body)}`);
  assert.equal(refused.body.code, "agent_folder_missing");
  assert.equal(refused.body.error, "AgentFolder is unavailable.");
  assert.equal(refused.body.session_restart_started, false);
  assert.doesNotMatch(JSON.stringify(refused.body), /ENOENT|lstat/, "no raw file-system error");
  const after = await status();
  assert.equal(after.session_id ?? after.session?.session_id ?? sessionId, sessionId);
  assert.equal(JSON.stringify(after.status ?? after.session?.status), JSON.stringify(before.status ?? before.session?.status), "the Session was not touched");

  // The folder is back: Restart works as before.
  renameSync(`${agentFolder}-deleted`, agentFolder);
  const restarted = await requestJson(baseUrl, "/session/restart", { method: "POST", token, body: { session_id: sessionId } });
  assert.equal(restarted.status, 200, `restart with the folder back: ${JSON.stringify(restarted.body)}`);
  console.log("ok - P559 Restart with the AgentFolder deleted answers agent_folder_missing (409), not 500; with the folder back it restarts");
} catch (error) {
  console.error(logs.join("").slice(-4000));
  throw error;
} finally {
  child.kill("SIGTERM");
  await new Promise((resolve) => child.once("exit", resolve));
  rmSync(testRoot, { recursive: true, force: true });
}
