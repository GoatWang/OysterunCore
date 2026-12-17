// P423 2a fix (Verifier 2, 2026-11-09): a real Host process runs an agy Session
// against the fake `agy acp`. What the Host stores and shows must carry agy's
// tool results: the Chat row text, and "View details" (/session/tool-event-detail)
// with the command output, its exit code and a file write's diff. A command that
// agy moved to the background and that reports later shows readable text, not
// the raw ACP content array.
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
const testRoot = mkdtempSync(join(tmpdir(), "oysterun-p423-http-"));
const configDir = join(testRoot, "config");
const browseRoot = join(testRoot, "agents");
const agentFolder = join(browseRoot, "p423-agent");
const binDir = join(testRoot, "bin");
const dashboardPassword = "p423-test-password";
mkdirSync(agentFolder, { recursive: true });
mkdirSync(binDir, { recursive: true });
// An unparsable hooks.json: the Session chats and shows the "detection unavailable" notice.
mkdirSync(join(testRoot, ".gemini", "config"), { recursive: true });
writeFileSync(join(testRoot, ".gemini", "config", "hooks.json"), "{ broken");

// The fake agy is the `agy` the Host finds on PATH.
const fakeAgy = join(binDir, "agy");
writeFileSync(fakeAgy, `#!/bin/sh\nexec "${process.execPath}" "${join(__dirname, "fixtures", "p423-fake-agy-acp.mjs")}" normal\n`);
chmodSync(fakeAgy, 0o755);

const originalConfigDir = process.env.OYSTERUN_CONFIG_DIR;
process.env.OYSTERUN_CONFIG_DIR = configDir;
const { writeConfig } = await import(`./config.mjs?p423=${Date.now()}`);
const { hashDashboardPassword } = await import(`./dashboard-password.mjs?p423=${Date.now()}`);
const { writeProviderModelParams } = await import("./provider-model-params.mjs");
writeProviderModelParams({ provider_models: { agy: { models: [{
  id: "gemini-3.8-flash", reasoningEffortOptions: ["low", "medium", "high"], defaultReasoningEffort: "high",
}] } } }, { configDir });
writeConfig({
  dashboard_user: "admin",
  dashboard_password_hash: hashDashboardPassword(dashboardPassword),
  default_browse_path: browseRoot,
  device_id: "p423-boundary-host",
  device_token: ["p423", "boundary", "credential"].join("-"),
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
});
const child = spawn(process.execPath, ["server.mjs"], { cwd: __dirname, env: childEnv, stdio: ["ignore", "pipe", "pipe"] });
child.stdout.on("data", (chunk) => logs.push(chunk.toString()));
child.stderr.on("data", (chunk) => logs.push(chunk.toString()));

let lastPage = null;
try {
  await waitFor("P423 test Host health", async () => (await fetch(`${baseUrl}/health`)).ok);
  const login = await requestJson(baseUrl, "/auth/login", { method: "POST", body: { username: "admin", password: dashboardPassword } });
  assert.equal(login.status, 200, JSON.stringify(login.body));
  const token = login.body.token;
  const start = await requestJson(baseUrl, "/session/start", {
    method: "POST",
    token,
    body: { agent_id: "p423-agent", agent_folder: agentFolder, session_name: "P423 tool results", provider: "agy",
      model: "gemini-3.8-flash", reasoning_effort: "high" },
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

  // A command with output and exit code, then a file write with a diff: one Chat tool row.
  const messages = await turn("run the tools", "Hello from agy");
  const toolMessages = (messages.messages || []).filter((message) => (message.tool_events || []).length);
  assert.equal(toolMessages.length, 1, "one Chat row for the tool run");
  const [row] = toolMessages;
  assert.equal(row.tool_events[0].name, "run_command");
  const query = new URLSearchParams({
    session_id: sessionId,
    matrix_room_id: row.tool_events[0].matrix_room_id,
    matrix_event_id: row.matrix_event_id,
    tool_storage_generation: "sqlite_continuation_v1",
  });
  const detail = await requestJson(baseUrl, `/session/tool-event-detail?${query}`, { token });
  assert.equal(detail.status, 200, JSON.stringify(detail.body));
  const invocations = detail.body.invocations || [];
  assert.deepEqual(invocations.map((entry) => entry.tool_name), ["run_command", "write_file"]);
  const [command, write] = invocations;
  assert.equal(command.state, "succeeded");
  assert.deepEqual(command.call, { CommandLine: "echo hi", WaitMsBeforeAsync: 5000 });
  assert.equal(command.output, "hi\n", "View details shows the command output");
  assert.equal(command.result.exit_code, 0, "View details shows the exit code");
  assert.equal(command.result.status, "completed");
  assert.equal(write.state, "succeeded");
  assert.deepEqual(write.result.diff, { path: "/tmp/x.txt", newText: "X\n" }, "View details shows the diff");

  // Oysterun notices from the agy path are a plain line, never a {"notice": ...} tool card.
  const notice = "Background completion detection is unavailable: Oysterun could not update ~/.gemini/config/hooks.json. Subagent results appear in your next message.";
  const noticePage = await waitFor("the notice line", async () => {
    const page = await requestJson(baseUrl, `/session/messages?session_id=${encodeURIComponent(sessionId)}&limit=200`, { token });
    lastPage = page.body;
    return (page.body.messages || []).some((message) => message.text === notice) ? page.body : null;
  });
  const noticeRows = noticePage.messages.filter((message) => message.text === notice);
  assert.equal(noticeRows.length, 1, "the notice is shown once as its own line");
  assert.equal((noticeRows[0].tool_events || []).length, 0, "the notice is not a tool card");
  assert.doesNotMatch(JSON.stringify(noticePage.messages), /"notice"/);

  // A late result of a command agy moved to the background: readable text, not raw JSON.
  const orphanPage = await turn("[orphan] report", "ORPHAN DONE");
  const orphan = (orphanPage.messages || []).find((message) =>
    (message.tool_events || []).some((event) => (event.call_id || event.tool_call_id) === "call_earlier"));
  assert.ok(orphan, "the late result has a Chat row");
  assert.equal(orphan.text, "Command was terminated by signal or canceled.\n\nNo output from the command.");
  assert.doesNotMatch(orphan.text, /"type"\s*:\s*"content"/);
  // P518 (Owner 2026-11-13, replaces the P423 item 1 coupling): a Session Profile Notifications save from an agy
  // Session writes only the notification setting. A folder without a config gets no provider, model or effort, and
  // a folder that already stores them keeps them unchanged.
  const configPath = join(agentFolder, ".oysterun", "config.json");
  async function saveProfileAndReadSetup() {
    const saved = await requestJson(baseUrl, "/session/profile-config", { method: "PATCH", token,
      body: { session_id: sessionId, notifications_enabled: true, persist_config: true } });
    assert.equal(saved.status, 200, JSON.stringify(saved.body));
    const folderConfig = JSON.parse(readFileSync(configPath, "utf8"));
    const setup = await requestJson(baseUrl, `/dev/folder-config?path=${encodeURIComponent(agentFolder)}`, { token });
    assert.equal(setup.status, 200, JSON.stringify(setup.body));
    return { folderConfig, setup: setup.body };
  }
  const first = await saveProfileAndReadSetup();
  assert.equal(first.folderConfig.notifications.enabled, true);
  for (const key of ["provider", "model", "reasoning_effort"]) {
    assert.equal(Object.hasOwn(first.folderConfig.interface || {}, key), false, `no interface.${key}`);
    assert.equal(Object.hasOwn(first.folderConfig, key), false, `no top-level ${key}`);
  }
  const stored = { ...first.folderConfig,
    interface: { ...first.folderConfig.interface, provider: "agy", model: "gemini-3.8-flash", reasoning_effort: "high" } };
  writeFileSync(configPath, JSON.stringify(stored, null, 2));
  const again = await saveProfileAndReadSetup();
  assert.deepEqual(again.folderConfig.interface, stored.interface);
  assert.deepEqual([again.setup.provider, again.setup.model, again.setup.reasoningEffort], ["agy", "gemini-3.8-flash", "high"]);
  console.log("P423 agy tool results HTTP PASS: output, exit code and diff stored and shown; late result readable");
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
