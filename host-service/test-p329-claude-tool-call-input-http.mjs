// P329 end to end: a real Host process runs Claude Sessions whose ACP runner
// replays the recorded claude-agent-acp traces (empty tool_call, input in a
// later update). The committed Chat tool row and "View details" (stored
// tool_event_details file + SQLite continuation, /session/tool-event-detail)
// must carry the full input. A tool event over the Matrix transfer budget is
// stored as a bounded Matrix preview plus a tool_event_details file; the large
// Write turn proves the first tool.call's file holds the full input and is read
// back by View details.
// P452: the production-isolation guard runs before any Host module is imported.
import "./production-isolation-test-guard.mjs";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { chmodSync, mkdirSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const __dirname = dirname(fileURLToPath(import.meta.url));
const testRoot = mkdtempSync(join(tmpdir(), "oysterun-p329-http-"));
const configDir = join(testRoot, "config");
const browseRoot = join(testRoot, "agents");
const agentFolder = join(browseRoot, "p329-agent");
const binDir = join(testRoot, "bin");
const dashboardPassword = "p329-test-password";
mkdirSync(agentFolder, { recursive: true });
mkdirSync(binDir, { recursive: true });

// Larger than ROUTEC_TOOL_TRANSFER_INLINE_THRESHOLD_BYTES (8 KiB).
const LARGE_WRITE_CONTENT = Array.from({ length: 400 }, (_, index) => `p329 write line ${index} ${"x".repeat(40)}`).join("\n") + "\n";
const EXPECTED_INPUT_KEYS = {
  Bash: ["command", "description"],
  Read: ["file_path"],
  Edit: ["file_path", "new_string", "old_string", "replace_all"],
  Write: ["content", "file_path"],
};

// Fake `claude` CLI: only the logged-in auth status the Host reads.
const fakeClaude = join(binDir, "claude");
writeFileSync(
  fakeClaude,
  `#!${process.execPath}
const args = process.argv.slice(2);
if (args[0] === "auth" && args[1] === "status") {
  process.stdout.write(JSON.stringify({ loggedIn: true, authMethod: "oauth", apiProvider: "firstParty" }) + "\\n");
}
process.exit(0);
`
);
chmodSync(fakeClaude, 0o755);

// Fake claude-agent-acp runner: answers the handshake and, for each prompt,
// replays the recorded session/update stream named in the prompt, or ("[p329
// write]") one large Write call in the same 0.44.0 shape.
const fakeRunner = join(binDir, "claude-agent-acp");
writeFileSync(
  fakeRunner,
  `#!${process.execPath}
const { readFileSync } = require("fs");
const fixtureDir = ${JSON.stringify(join(__dirname, "test-fixtures", "p329"))};
let providerSessionId = "p329-provider-session";
let buffer = "";
const write = (payload) => process.stdout.write(JSON.stringify(payload) + "\\n");
const respond = (id, result) => write({ jsonrpc: "2.0", id, result });
function writeCallUpdates() {
  const toolCallId = "toolu_p329_write";
  const meta = { claudeCode: { toolName: "Write" } };
  const input = { file_path: "/tmp/p329/new.txt", content: ${JSON.stringify(LARGE_WRITE_CONTENT)} };
  return [
    { _meta: meta, toolCallId, sessionUpdate: "tool_call", rawInput: {}, status: "pending", title: "Write", kind: "edit", content: [], locations: [] },
    { _meta: meta, toolCallId, sessionUpdate: "tool_call_update", rawInput: input, title: "Write " + input.file_path, kind: "edit", content: [{ type: "diff", path: input.file_path, oldText: null, newText: input.content }], locations: [{ path: input.file_path }] },
    { sessionUpdate: "usage_update", used: 100, size: 200000 },
    { _meta: meta, toolCallId, sessionUpdate: "tool_call_update", status: "completed", rawOutput: "File created successfully at: " + input.file_path },
  ];
}
function replay(id, text) {
  let updates;
  if (text.includes("[p329 write]")) {
    updates = [
      ...writeCallUpdates(),
      { sessionUpdate: "agent_message_chunk", content: { type: "text", text: "DONE" }, messageId: "msg_p329_write_done" },
    ];
  } else {
    const version = text.includes("[p329 0.93.0]") ? "0.93.0" : "0.44.0";
    const fixture = JSON.parse(readFileSync(fixtureDir + "/claude-bridge-" + version + "-bash-read-edit.json", "utf8"));
    updates = fixture.records
      .filter((record) => record.message.method === "session/update")
      .map((record) => record.message.params.update);
  }
  let index = 0;
  const next = () => {
    if (index < updates.length) {
      write({ jsonrpc: "2.0", method: "session/update", params: { sessionId: providerSessionId, update: updates[index++] } });
      setTimeout(next, 3);
      return;
    }
    respond(id, { stopReason: "end_turn", usage: null });
  };
  next();
}
function handle(message) {
  if (message.method === "initialize") {
    return respond(message.id, { protocolVersion: 1, agentInfo: { name: "p329-fake-claude-acp" }, capabilities: { loadSession: true } });
  }
  if (message.method === "session/new" || message.method === "session/load") {
    providerSessionId = message.params?.sessionId || providerSessionId;
    return respond(message.id, {
      sessionId: providerSessionId,
      commands: [],
      configOptions: [{ id: "model", label: "Model", currentValue: "sonnet", options: [{ id: "sonnet", label: "Sonnet" }] }],
    });
  }
  if (message.method === "session/prompt") {
    const text = (message.params?.prompt || []).map((block) => block?.text || "").join("");
    return replay(message.id, text);
  }
  if (Object.prototype.hasOwnProperty.call(message, "id")) respond(message.id, {});
}
process.stdin.setEncoding("utf8");
process.stdin.on("data", (chunk) => {
  buffer += chunk;
  const lines = buffer.split("\\n");
  buffer = lines.pop() || "";
  for (const line of lines) {
    if (!line.trim()) continue;
    let message;
    try { message = JSON.parse(line); } catch { continue; }
    if (message.method) handle(message);
  }
});
process.stdin.on("end", () => process.exit(0));
`
);
chmodSync(fakeRunner, 0o755);

const originalConfigDir = process.env.OYSTERUN_CONFIG_DIR;
process.env.OYSTERUN_CONFIG_DIR = configDir;
const { writeConfig } = await import(`./config.mjs?p329=${Date.now()}`);
const { hashDashboardPassword } = await import(`./dashboard-password.mjs?p329=${Date.now()}`);
const { createToolEventDetailStore } = await import(`./tool-event-detail-store.mjs?p329=${Date.now()}`);
const { hostStoragePath } = await import("./storage-layout.mjs");
const { writeProviderModelParams } = await import("./provider-model-params.mjs");
writeProviderModelParams({ provider_models: { claude: { models: [{
  id: "sonnet", reasoningEffortOptions: ["auto", "low", "medium", "high"], defaultReasoningEffort: "high",
}] } } }, { configDir });
writeConfig({
  dashboard_user: "admin",
  dashboard_password_hash: hashDashboardPassword(dashboardPassword),
  default_browse_path: browseRoot,
  device_id: "p329-boundary-host",
  device_token: ["p329", "boundary", "credential"].join("-"),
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

function toolRows(messagesBody) {
  const rows = [];
  for (const message of messagesBody.messages || []) {
    for (const toolEvent of message.tool_events || []) {
      rows.push({ message, toolEvent });
    }
  }
  return rows;
}

let lastMessagesPage = null;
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
  OYSTERUN_TEST_CLAUDE_ACP_RUNNER_PATH: fakeRunner,
});
const child = spawn(process.execPath, ["server.mjs"], {
  cwd: __dirname,
  env: childEnv,
  stdio: ["ignore", "pipe", "pipe"],
});
child.stdout.on("data", (chunk) => logs.push(chunk.toString()));
child.stderr.on("data", (chunk) => logs.push(chunk.toString()));

try {
  await waitFor("P329 test Host health", async () => (await fetch(`${baseUrl}/health`)).ok);
  const login = await requestJson(baseUrl, "/auth/login", {
    method: "POST",
    body: { username: "admin", password: dashboardPassword },
  });
  assert.equal(login.status, 200, JSON.stringify(login.body));
  const token = login.body.token;
  const detailStore = createToolEventDetailStore({ configDir });

  async function runTurn(label, promptTag) {
    const start = await requestJson(baseUrl, "/session/start", {
      method: "POST",
      token,
      body: {
        agent_id: "p329-agent",
        agent_folder: agentFolder,
        session_name: `P329 ${label}`,
        provider: "claude",
        model: "sonnet",
        reasoning_effort: "auto",
        permission_mode: "bypassPermissions",
      },
    });
    assert.equal(start.status, 200, `${label} start: ${JSON.stringify(start.body)}`);
    const sessionId = start.body.session_id;
    const send = await requestJson(baseUrl, "/session/send", {
      method: "POST",
      token,
      body: { session_id: sessionId, text: `Run the tools ${promptTag}`, nickname: "Owner" },
    });
    assert.equal(send.status, 200, `${label} send: ${JSON.stringify(send.body)}`);
    // One consecutive tool run is one Chat row: its first tool event is kept
    // in Matrix, later ones in the SQLite continuation.
    const messages = await waitFor(`${label} committed tool row and turn end`, async () => {
      const page = await requestJson(
        baseUrl,
        `/session/messages?session_id=${encodeURIComponent(sessionId)}&limit=200`,
        { token }
      );
      lastMessagesPage = page.body;
      const done = (page.body.messages || []).some((message) => message.role === "assistant" && message.text === "DONE");
      return done && toolRows(page.body).length > 0 ? page.body : null;
    });
    const rows = toolRows(messages);
    assert.equal(rows.length, 1, `${label} one Chat row for the tool run`);
    const [{ message, toolEvent }] = rows;
    const identity = {
      sessionId,
      matrixRoomId: toolEvent.matrix_room_id,
      matrixEventId: message.matrix_event_id,
    };
    assert.ok(identity.matrixRoomId && identity.matrixEventId, `${label} row identity`);
    // "View details": the route the UI calls (detail file + SQLite continuation).
    const query = new URLSearchParams({
      session_id: identity.sessionId,
      matrix_room_id: identity.matrixRoomId,
      matrix_event_id: identity.matrixEventId,
      tool_storage_generation: "sqlite_continuation_v1",
    });
    const detail = await requestJson(baseUrl, `/session/tool-event-detail?${query}`, { token });
    assert.equal(detail.status, 200, `${label} detail: ${JSON.stringify(detail.body)}`);
    return { toolEvent, identity, invocations: detail.body.invocations || [] };
  }

  for (const version of ["0.44.0", "0.93.0"]) {
    const { toolEvent, invocations } = await runTurn(version, `[p329 ${version}]`);
    // The Chat row: the run's first tool event is a tool.call with the full input.
    assert.equal(toolEvent.type, "tool.call");
    assert.equal(toolEvent.name, "Bash");
    assert.deepEqual(Object.keys(toolEvent.input || {}).sort(), EXPECTED_INPUT_KEYS.Bash);
    assert.equal(toolEvent.input.command, "echo RCA-BASH-OK && ls");
    // View details: every call of the run has its full input, joined with its result.
    assert.deepEqual(invocations.map((entry) => entry.name ?? entry.tool_name), ["Bash", "Read", "Edit"]);
    for (const invocation of invocations) {
      const name = invocation.name ?? invocation.tool_name;
      assert.deepEqual(Object.keys(invocation.call || {}).sort(), EXPECTED_INPUT_KEYS[name], `${version} ${name} View details call`);
      assert.equal(invocation.state, "succeeded", `${version} ${name} result joined`);
    }
    assert.deepEqual(invocations[0].call, toolEvent.input);
  }

  // Large Write: the first tool.call of its run is over the transfer budget,
  // so Matrix keeps a bounded preview and the full event goes to its
  // tool_event_details file.
  const write = await runTurn("write", "[p329 write]");
  assert.equal(write.toolEvent.type, "tool.call");
  assert.equal(write.toolEvent.name, "Write");
  // The row keeps a bounded preview of the real input (not {}).
  assert.equal(write.toolEvent.input?.projection_reason, "tool_payload_exceeds_transfer_threshold");
  assert.equal(write.toolEvent.detail_available, true);
  assert.ok(write.toolEvent.input.preview_first.includes('"file_path": "/tmp/p329/new.txt"'), "Write row preview shows its file_path");
  assert.ok(write.toolEvent.input.preview_first.includes("p329 write line 0"), "Write row preview shows its content");
  const record = detailStore.readToolEventDetailRecord(write.identity);
  assert.ok(record, "Write tool_event_details file exists for the first tool.call");
  const recordText = JSON.stringify(record);
  assert.ok(recordText.includes(JSON.stringify(LARGE_WRITE_CONTENT).slice(1, 200)), "detail file holds the Write content");
  assert.ok(recordText.includes("/tmp/p329/new.txt"), "detail file holds the Write file_path");
  assert.ok(
    readdirSync(hostStoragePath(configDir, "tool_event_details"), { recursive: true }).length > 0,
    "tool_event_details files were written"
  );
  assert.equal(write.invocations.length, 1);
  assert.deepEqual(write.invocations[0].call, { file_path: "/tmp/p329/new.txt", content: LARGE_WRITE_CONTENT }, "View details reads the full Write input back");
  assert.equal(write.invocations[0].state, "succeeded");
  console.log("P329 Claude tool call input end-to-end checks PASS");
} catch (err) {
  console.error(logs.join("").slice(-6000));
  console.error(
    "last messages page:",
    JSON.stringify(
      (lastMessagesPage?.messages || []).map((message) => ({
        role: message.role,
        text: String(message.text || "").slice(0, 80),
        tools: (message.tool_events || []).map((toolEvent) => [toolEvent.type, toolEvent.name]),
      }))
    )
  );
  throw err;
} finally {
  child.kill("SIGTERM");
  await new Promise((resolve) => child.once("exit", resolve));
  rmSync(testRoot, { recursive: true, force: true });
}
