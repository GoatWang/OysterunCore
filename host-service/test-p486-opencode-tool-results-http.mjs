// P486 (VM check 2026-11-13): a real Host process runs an OpenCode Session against
// the fake `opencode acp`. What the Host stores and shows must carry OpenCode's
// tool cards: the shell command with its input and output, and a subagent's
// `task` card, all in the Chat and in "View details" (/session/tool-event-detail).
// On the walk VM the first build kept only the first pending card.
// P452: the production-isolation guard runs before any Host module is imported.
import "./production-isolation-test-guard.mjs";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const __dirname = dirname(fileURLToPath(import.meta.url));
const testRoot = mkdtempSync(join(tmpdir(), "oysterun-p486-http-"));
const configDir = join(testRoot, "config");
const browseRoot = join(testRoot, "agents");
const agentFolder = join(browseRoot, "p486-agent");
const binDir = join(testRoot, "bin");
const dashboardPassword = "p486-test-password";
mkdirSync(agentFolder, { recursive: true });
mkdirSync(binDir, { recursive: true });
// The fake opencode is the `opencode` the Host finds on PATH; it stores its turns for `opencode export`.
const fakeOpencode = join(binDir, "opencode");
writeFileSync(fakeOpencode, `#!/bin/sh\nexec "${process.execPath}" "${join(__dirname, "fixtures", "p486-fake-opencode.mjs")}" "$@"\n`);
chmodSync(fakeOpencode, 0o755);
const fakeState = join(testRoot, "fake-opencode-state.json");

const originalConfigDir = process.env.OYSTERUN_CONFIG_DIR;
process.env.OYSTERUN_CONFIG_DIR = configDir;
const { writeConfig } = await import(`./config.mjs?p486=${Date.now()}`);
const { hashDashboardPassword } = await import(`./dashboard-password.mjs?p486=${Date.now()}`);
const { writeProviderModelParams } = await import("./provider-model-params.mjs");
writeProviderModelParams({ provider_models: { opencode: { models: [{
  id: "openai/gpt-6-luna", reasoningEffortOptions: ["none", "low", "medium", "high"], defaultReasoningEffort: "none",
}] } } }, { configDir });
writeConfig({
  dashboard_user: "admin",
  dashboard_password_hash: hashDashboardPassword(dashboardPassword),
  default_browse_path: browseRoot,
  device_id: "p486-boundary-host",
  device_token: ["p486", "boundary", "credential"].join("-"),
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

async function waitFor(label, fn, timeoutMs = 60_000) {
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
  FAKE_OPENCODE_STATE: fakeState,
});
const child = spawn(process.execPath, ["server.mjs"], { cwd: __dirname, env: childEnv, stdio: ["ignore", "pipe", "pipe"] });
child.stdout.on("data", (chunk) => logs.push(chunk.toString()));
child.stderr.on("data", (chunk) => logs.push(chunk.toString()));

let lastPage = null;
try {
  await waitFor("P486 test Host health", async () => (await fetch(`${baseUrl}/health`)).ok);
  const login = await requestJson(baseUrl, "/auth/login", { method: "POST", body: { username: "admin", password: dashboardPassword } });
  assert.equal(login.status, 200, JSON.stringify(login.body));
  const token = login.body.token;
  const start = await requestJson(baseUrl, "/session/start", {
    method: "POST",
    token,
    body: { agent_id: "p486-agent", agent_folder: agentFolder, session_name: "P486 tool results", provider: "opencode",
      model: "openai/gpt-6-luna", reasoning_effort: "high" },
  });
  assert.equal(start.status, 200, JSON.stringify(start.body));
  const sessionId = start.body.session_id;

  async function turn(text, doneText) {
    const send = await requestJson(baseUrl, "/session/send", { method: "POST", token, body: { session_id: sessionId, text, nickname: "Owner" } });
    assert.equal(send.status, 200, JSON.stringify(send.body));
    return await waitFor(`reply ${doneText}`, async () => {
      const page = await requestJson(baseUrl, `/session/messages?session_id=${encodeURIComponent(sessionId)}&limit=200`, { token });
      lastPage = page.body;
      return (page.body.messages || []).some((message) => message.role === "assistant" && message.text === doneText) ? page.body : null;
    });
  }
  async function detailOf(row) {
    const query = new URLSearchParams({
      session_id: sessionId,
      matrix_room_id: row.tool_events[0].matrix_room_id,
      matrix_event_id: row.matrix_event_id,
      tool_storage_generation: "sqlite_continuation_v1",
    });
    const detail = await requestJson(baseUrl, `/session/tool-event-detail?${query}`, { token });
    assert.equal(detail.status, 200, JSON.stringify(detail.body));
    return detail.body.invocations || [];
  }

  // A shell command: its card shows the command and, once done, its output.
  const tools = await turn("TOOLS", "TOOLS-OK");
  const toolRows = (tools.messages || []).filter((message) => (message.tool_events || []).length);
  assert.equal(toolRows.length, 1, "one Chat row for the tool run");
  const [command] = await detailOf(toolRows[0]);
  assert.equal(command.state, "succeeded", JSON.stringify(command));
  assert.deepEqual(command.call, { command: "echo one", cwd: "/fake/cwd" }, "View details shows the command");
  assert.equal(command.output, "one\n", "View details shows the output");
  assert.match(toolRows[0].text, /echo one/, "the Chat card shows the command, not only the folder");

  // A subagent: a `task` card with its description and prompt, and its result.
  const sub = await turn("SUBAGENT", "SUB-OK");
  const subRow = (sub.messages || []).find((message) =>
    (message.tool_events || []).some((event) => (event.call_id || event.tool_call_id) === "call_sub"));
  assert.ok(subRow, "the subagent has a Chat row");
  const [task] = await detailOf(subRow);
  assert.equal(task.state, "succeeded", JSON.stringify(task));
  assert.equal(task.call.description, "Run requested shell command");
  assert.match(task.output, /sub-done/);
  console.log("P486 OpenCode tool results HTTP PASS: command input and output, subagent card stored and shown");
} catch (error) {
  console.error(JSON.stringify(lastPage, null, 2).slice(0, 8000));
  console.error(logs.join("").slice(-8000));
  throw error;
} finally {
  child.kill("SIGTERM");
  await new Promise((resolve) => {
    const timer = setTimeout(() => { child.kill("SIGKILL"); resolve(); }, 5_000);
    child.once("exit", () => { clearTimeout(timer); resolve(); });
  });
  rmSync(testRoot, { recursive: true, force: true });
}
