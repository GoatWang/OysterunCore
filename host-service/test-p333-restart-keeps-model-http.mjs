// P333 end to end: a real Host process runs Codex, Claude and Grok Sessions on
// fake provider binaries. The Agent folder config names another model and
// effort (as in the Codex Restart Model RCA, repro A1/A3). POST
// /session/restart without a model must keep the Session's model and
// reasoning effort: in what the provider is resumed with, in
// /session/status, in the Session history record and in the desired-open
// record. A restart that names a model uses it.
// P452: the production-isolation guard runs before any Host module is imported.
import "./production-isolation-test-guard.mjs";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const __dirname = dirname(fileURLToPath(import.meta.url));
const testRoot = mkdtempSync(join(tmpdir(), "oysterun-p333-http-"));
const configDir = join(testRoot, "config");
const browseRoot = join(testRoot, "agents");
const agentFolder = join(browseRoot, "p333-agent");
const binDir = join(testRoot, "bin");
const providerLog = join(testRoot, "provider-requests.jsonl");
const dashboardPassword = "p333-test-password";
mkdirSync(join(agentFolder, ".oysterun"), { recursive: true });
mkdirSync(binDir, { recursive: true });
// The incident folder's model fields (RCA evidence/agent_folder_config_model_fields.json).
writeFileSync(
  join(agentFolder, ".oysterun", "config.json"),
  JSON.stringify({ interface: { provider: "codex", model: "gpt-5.5", reasoning_effort: "max" }, model: "gpt-5.5" }, null, 2)
);

function writeExecutable(name, body) {
  const path = join(binDir, name);
  writeFileSync(path, `#!${process.execPath}\n${body}`);
  chmodSync(path, 0o755);
  return path;
}

// Shared JSON-RPC line loop for the fakes; every request is appended to the log.
const rpcLoop = `
const { appendFileSync } = require("fs");
const log = (entry) => appendFileSync(${JSON.stringify(providerLog)}, JSON.stringify(entry) + "\\n");
const write = (payload) => process.stdout.write(JSON.stringify(payload) + "\\n");
const respond = (id, result) => write({ jsonrpc: "2.0", id, result });
let buffer = "";
function serve(provider, handle) {
  process.stdin.setEncoding("utf8");
  process.stdin.on("data", (chunk) => {
    buffer += chunk;
    const lines = buffer.split("\\n");
    buffer = lines.pop() || "";
    for (const line of lines) {
      if (!line.trim()) continue;
      let message;
      try { message = JSON.parse(line); } catch { continue; }
      if (!message.method) continue;
      log({ provider, pid: process.pid, argv: process.argv.slice(2), method: message.method, params: message.params ?? null });
      handle(message);
    }
  });
  process.stdin.on("end", () => process.exit(0));
}
`;

// Fake `codex app-server`: a thread per thread/start; a turn answers "DONE".
writeExecutable(
  "codex",
  `${rpcLoop}
if (process.argv[2] !== "app-server") { process.stdout.write("codex-cli 0.163.0\\n"); process.exit(0); }
let threadSeq = 0, turnSeq = 0;
serve("codex", (message) => {
  const { id, method, params } = message;
  if (!Object.prototype.hasOwnProperty.call(message, "id")) return;
  if (method === "thread/start") return respond(id, { thread: { id: "p333-thread-" + (++threadSeq) } });
  if (method === "thread/resume") return respond(id, { thread: { id: params.threadId }, initialTurnsPage: { data: [] } });
  if (method === "turn/start") {
    const threadId = params.threadId, turnId = "p333-turn-" + (++turnSeq);
    respond(id, { turn: { id: turnId, status: "inProgress" } });
    setTimeout(() => write({ jsonrpc: "2.0", method: "turn/started", params: { threadId, turn: { id: turnId, status: "inProgress" } } }), 5);
    setTimeout(() => write({ jsonrpc: "2.0", method: "item/completed", params: { threadId, turnId, item: { id: "msg-" + turnId, type: "agentMessage", text: "DONE" } } }), 10);
    setTimeout(() => write({ jsonrpc: "2.0", method: "turn/completed", params: { threadId, turn: { id: turnId, status: "completed" } } }), 15);
    return;
  }
  respond(id, method === "model/list" ? { data: [] } : {});
});
`
);

// Fake `claude` CLI (auth status only) and claude-agent-acp runner with model
// and effort config options.
writeExecutable(
  "claude",
  `const args = process.argv.slice(2);
if (args[0] === "auth" && args[1] === "status") process.stdout.write(JSON.stringify({ loggedIn: true, authMethod: "oauth", apiProvider: "firstParty" }) + "\\n");
process.exit(0);
`
);
const fakeClaudeRunner = writeExecutable(
  "claude-agent-acp",
  `${rpcLoop}
let providerSessionId = "p333-claude-session";
const configOptions = () => [
  { id: "model", name: "Model", category: "model", type: "select", currentValue: "opus", options: [{ value: "opus", name: "Opus" }, { value: "sonnet", name: "Sonnet" }, { value: "haiku", name: "Haiku" }] },
  { id: "effort", name: "Effort", category: "thought_level", type: "select", currentValue: "high", options: ["low", "medium", "high", "max"].map((value) => ({ value, name: value })) },
];
serve("claude", (message) => {
  const { id, method, params } = message;
  if (!Object.prototype.hasOwnProperty.call(message, "id")) return;
  if (method === "initialize") return respond(id, { protocolVersion: 1, agentInfo: { name: "p333-fake-claude-acp" }, agentCapabilities: { loadSession: true } });
  if (method === "session/new" || method === "session/load") {
    providerSessionId = params?.sessionId || providerSessionId;
    return respond(id, { sessionId: providerSessionId, commands: [], configOptions: configOptions() });
  }
  if (method === "session/set_config_option") return respond(id, { configOptions: configOptions() });
  if (method === "session/prompt") {
    write({ jsonrpc: "2.0", method: "session/update", params: { sessionId: providerSessionId, update: { sessionUpdate: "agent_message_chunk", content: { type: "text", text: "DONE" }, messageId: "msg_p333_" + Date.now() } } });
    return setTimeout(() => respond(id, { stopReason: "end_turn", usage: null }), 5);
  }
  respond(id, {});
});
`
);

// Fake official Grok CLI: version probe, then ACP over stdio.
const fakeGrok = writeExecutable(
  "grok",
  `${rpcLoop}
if (process.argv.includes("--version")) { process.stdout.write("grok 1.0.50\\n"); process.exit(0); }
let providerSessionId = "p333-grok-session";
serve("xai", (message) => {
  const { id, method, params } = message;
  if (!Object.prototype.hasOwnProperty.call(message, "id")) return;
  if (method === "initialize") return respond(id, { protocolVersion: 1, agentCapabilities: { loadSession: true }, authMethods: [{ id: "cached_token", name: "Cached token" }] });
  if (method === "session/new" || method === "session/load") {
    providerSessionId = params?.sessionId || providerSessionId;
    return respond(id, method === "session/new" ? { sessionId: providerSessionId } : {});
  }
  if (method === "session/set_config_option") return respond(id, { configOptions: [{ id: "model", name: "Model", category: "model", type: "select", currentValue: params?.value, options: [{ value: params?.value, name: params?.value }] }] });
  if (method === "session/prompt") {
    write({ jsonrpc: "2.0", method: "session/update", params: { sessionId: providerSessionId, update: { sessionUpdate: "agent_message_chunk", content: { type: "text", text: "DONE" } } } });
    return setTimeout(() => respond(id, { stopReason: "end_turn" }), 5);
  }
  respond(id, {});
});
`
);

const originalConfigDir = process.env.OYSTERUN_CONFIG_DIR;
process.env.OYSTERUN_CONFIG_DIR = configDir;
const { writeConfig } = await import(`./config.mjs?p333=${Date.now()}`);
const { hashDashboardPassword } = await import(`./dashboard-password.mjs?p333=${Date.now()}`);
const { writeProviderModelParams } = await import(`./provider-model-params.mjs?p333=${Date.now()}`);
const { hostStoragePath } = await import("./storage-layout.mjs");
writeConfig({
  dashboard_user: "admin",
  dashboard_password_hash: hashDashboardPassword(dashboardPassword),
  default_browse_path: browseRoot,
  device_id: "p333-boundary-host",
  device_token: ["p333", "boundary", "credential"].join("-"),
  cloud_registration_state: "registered",
  codex_command: join(binDir, "codex"),
  grok_command: fakeGrok,
});
writeProviderModelParams(
  {
    provider_models: {
      codex: { models: ['gpt-5.5','gpt-5.4','gpt-5.3-codex'].map(id=>({id,reasoningEffortOptions:['low','medium','high','max'],defaultReasoningEffort:'high'})) },
      claude: { models: ['opus','sonnet','haiku'].map(id=>({id,reasoningEffortOptions:['low','medium','high','max'],defaultReasoningEffort:'high'})) },
      xai: {
        source: "p333_fixture",
        models: [
          { id: "grok-4.7", label: "Grok 4.7", reasoningEffortOptions: ["low", "high"], defaultReasoningEffort: "high", hidden: false, isDefault: true },
          { id: "grok-4.6", label: "Grok 4.6", reasoningEffortOptions: ["low", "high"], defaultReasoningEffort: "high", hidden: false, isDefault: false },
        ],
      },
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

const providerRequests = () =>
  existsSync(providerLog)
    ? readFileSync(providerLog, "utf8").split("\n").filter(Boolean).map((line) => JSON.parse(line))
    : [];
const readStore = (name) => JSON.parse(readFileSync(hostStoragePath(configDir, name), "utf8"));
const historyRecord = (sessionId) => {
  const rows = readStore("session-history.json").filter((row) => row.session_id === sessionId);
  assert.equal(rows.length, 1, `one history record for ${sessionId}`);
  return rows[0];
};
const desiredOpenRecord = (sessionId) => {
  const rows = readStore("desired-open-sessions.json").sessions.filter((row) => row.session_id === sessionId);
  assert.equal(rows.length, 1, `one desired-open record for ${sessionId}`);
  return rows[0];
};

// What each provider was (re)started with, read from the fake's own log.
const PROVIDER_RUNTIME = {
  codex(requests) {
    const resume = requests.filter((entry) => entry.provider === "codex" && entry.method === "thread/resume").at(-1);
    assert.ok(resume, "Codex thread/resume");
    return { model: resume.params.model ?? null, effort: resume.params.config?.model_reasoning_effort ?? null };
  },
  claude(requests) {
    const loads = requests.filter((entry) => entry.provider === "claude" && entry.method === "session/load");
    assert.ok(loads.length, "Claude session/load");
    const pid = loads.at(-1).pid;
    const sets = requests.filter((entry) => entry.pid === pid && entry.method === "session/set_config_option");
    const value = (configId) => sets.filter((entry) => entry.params.configId === configId).at(-1)?.params.value ?? null;
    return { model: value("model"), effort: value("effort") };
  },
  xai(requests) {
    const load = requests.filter((entry) => entry.provider === "xai" && entry.method === "session/load").at(-1);
    assert.ok(load, "Grok session/load");
    const flag = (name) => (load.argv.includes(name) ? load.argv[load.argv.indexOf(name) + 1] : null);
    return { model: flag("--model"), effort: flag("--reasoning-effort") };
  },
};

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
  OYSTERUN_TEST_CLAUDE_ACP_RUNNER_PATH: fakeClaudeRunner,
});
const child = spawn(process.execPath, ["server.mjs"], { cwd: __dirname, env: childEnv, stdio: ["ignore", "pipe", "pipe"] });
child.stdout.on("data", (chunk) => logs.push(chunk.toString()));
child.stderr.on("data", (chunk) => logs.push(chunk.toString()));

try {
  await waitFor("P333 test Host health", async () => (await fetch(`${baseUrl}/health`)).ok);
  const login = await requestJson(baseUrl, "/auth/login", { method: "POST", body: { username: "admin", password: dashboardPassword } });
  assert.equal(login.status, 200, JSON.stringify(login.body));
  const token = login.body.token;

  async function startAndMessage({ label, provider, model, effort, extra = {} }) {
    const start = await requestJson(baseUrl, "/session/start", {
      method: "POST",
      token,
      body: { agent_id: "p333-agent", agent_folder: agentFolder, session_name: `P333 ${label}`, provider, model, reasoning_effort: effort, ...extra },
    });
    assert.equal(start.status, 200, `${label} start: ${JSON.stringify(start.body)}`);
    const sessionId = start.body.session_id;
    const send = await requestJson(baseUrl, "/session/send", { method: "POST", token, body: { session_id: sessionId, text: `P333 ${label} hello`, nickname: "Owner" } });
    assert.equal(send.status, 200, `${label} send: ${JSON.stringify(send.body)}`);
    await waitFor(`${label} reply`, async () => {
      const page = await requestJson(baseUrl, `/session/messages?session_id=${encodeURIComponent(sessionId)}&limit=50`, { token });
      return (page.body.messages || []).some((message) => message.role === "assistant" && message.text === "DONE");
    });
    return sessionId;
  }

  async function restart(label, sessionId, body = {}) {
    const response = await requestJson(baseUrl, "/session/restart", { method: "POST", token, body: { session_id: sessionId, ...body } });
    assert.equal(response.status, 200, `${label} restart: ${JSON.stringify(response.body)}`);
    return response.body;
  }

  async function assertKept(label, provider, sessionId, { model, effort, wire }) {
    const status = await requestJson(baseUrl, `/session/status?session_id=${encodeURIComponent(sessionId)}`, { token });
    assert.equal(status.status, 200, `${label} status`);
    const statusModel = status.body.model ?? status.body.session?.model;
    const statusEffort = status.body.reasoning_effort ?? status.body.session?.reasoning_effort;
    assert.equal(statusModel, model, `${label} /session/status model`);
    assert.equal(statusEffort, effort, `${label} /session/status reasoning_effort`);
    await waitFor(`${label} provider restart settings`, async () => {
      try {
        return JSON.stringify(PROVIDER_RUNTIME[provider](providerRequests())) === JSON.stringify(wire);
      } catch {
        return false;
      }
    });
    assert.deepEqual(PROVIDER_RUNTIME[provider](providerRequests()), wire, `${label} provider restarted with`);
    const history = historyRecord(sessionId);
    assert.equal(history.model, model, `${label} history model`);
    assert.equal(history.reasoning_effort, effort, `${label} history reasoning_effort`);
    await waitFor(`${label} desired-open record`, async () => desiredOpenRecord(sessionId).model === model);
    assert.equal(desiredOpenRecord(sessionId).reasoning_effort, effort, `${label} desired-open reasoning_effort`);
  }

  // Codex: the Session runs gpt-5.4 / low; the folder says gpt-5.5 / max.
  const codexId = await startAndMessage({ label: "codex", provider: "codex", model: "gpt-5.4", effort: "low", extra: { approval_policy: "never" } });
  const codexRestart = await restart("codex", codexId);
  assert.equal(codexRestart.model, "gpt-5.4");
  assert.equal(codexRestart.reasoning_effort, "low");
  await assertKept("codex", "codex", codexId, { model: "gpt-5.4", effort: "low", wire: { model: "gpt-5.4", effort: "low" } });
  // The restarted Session answers the next message.
  await requestJson(baseUrl, "/session/send", { method: "POST", token, body: { session_id: codexId, text: "P333 codex after restart", nickname: "Owner" } });
  await waitFor("codex turn after restart", async () =>
    providerRequests().filter((entry) => entry.provider === "codex" && entry.method === "turn/start").length >= 2
  );
  // A restart that names a model and effort uses them.
  const explicit = await restart("codex explicit", codexId, { model: "gpt-5.3-codex", reasoning_effort: "high" });
  assert.equal(explicit.model, "gpt-5.3-codex");
  await assertKept("codex explicit", "codex", codexId, { model: "gpt-5.3-codex", effort: "high", wire: { model: "gpt-5.3-codex", effort: "high" } });

  // Claude: the Session runs sonnet / low; for Claude the folder resolves to the Host default (opus).
  const claudeId = await startAndMessage({ label: "claude", provider: "claude", model: "sonnet", effort: "low", extra: { permission_mode: "bypassPermissions" } });
  await restart("claude", claudeId);
  await assertKept("claude", "claude", claudeId, { model: "sonnet", effort: "low", wire: { model: "sonnet", effort: "low" } });

  // Grok: the Session runs grok-4.6 / low; for Grok the folder resolves to the default grok-4.7.
  const grokId = await startAndMessage({ label: "grok", provider: "xai", model: "grok-4.6", effort: "low", extra: { approval_policy: "always-approve" } });
  await restart("grok", grokId);
  await assertKept("grok", "xai", grokId, { model: "grok-4.6", effort: "low", wire: { model: "grok-4.6", effort: "low" } });

  console.log("P333 restart keeps the Session model and effort: end-to-end checks PASS");
} catch (err) {
  console.error(logs.join("").slice(-8000));
  console.error("provider requests:", JSON.stringify(providerRequests().map((entry) => [entry.provider, entry.method, entry.params?.model ?? null])));
  throw err;
} finally {
  child.kill("SIGTERM");
  await new Promise((resolve) => child.once("exit", resolve));
  rmSync(testRoot, { recursive: true, force: true });
}
