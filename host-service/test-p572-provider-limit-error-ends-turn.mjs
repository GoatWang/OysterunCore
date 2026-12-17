// P572 (Owner 2026-11-15): after a provider usage-limit error, a new prompt, a Loop run or another Session's chat send
// left the Session "typing" forever. Claude's ACP bridge streams the limit text as a reply chunk and then refuses
// session/prompt ("Internal error: You've hit your weekly limit · resets 1am"); the reply cycle the chunk opened was
// never closed, so the Session kept "Claude is typing". A cross-Session callback to a target that refused before its
// turn started stayed waiting. Real Host process, real built pages, real Chromium, Claude Session on a
// claude-agent-acp stand-in.
// P452: the production-isolation guard runs before any Host module is imported.
import "./production-isolation-test-guard.mjs";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import Database from "better-sqlite3";

const __dirname = dirname(fileURLToPath(import.meta.url));
const testRoot = mkdtempSync(join(tmpdir(), "oysterun-p572-limit-"));
const configDir = join(testRoot, "config");
const browseRoot = join(testRoot, "agents");
const agentFolder = join(browseRoot, "p572-agent");
const binDir = join(testRoot, "bin");
const stateDir = join(testRoot, "runner-state");
const dashboardPassword = "p572-test-password";
for (const dir of [agentFolder, binDir, stateDir]) mkdirSync(dir, { recursive: true });

const fakeClaude = join(binDir, "claude");
writeFileSync(fakeClaude, `#!${process.execPath}
const args = process.argv.slice(2);
if (args[0] === "auth" && args[1] === "status") {
  process.stdout.write(JSON.stringify({ loggedIn: true, authMethod: "oauth", apiProvider: "firstParty" }) + "\\n");
}
process.exit(0);
`);
chmodSync(fakeClaude, 0o755);
const fakeRunner = join(binDir, "claude-agent-acp");
// P572: a claude-agent-acp stand-in. A prompt containing "[limit]" is refused at once with the usage-limit error
// Claude's ACP bridge returned on 2026-11-14; any other prompt gets "P572-OK".
writeFileSync(fakeRunner, `#!${process.execPath}
let buffer = "";
let sid = "p572-provider-session";
const write = (p) => process.stdout.write(JSON.stringify({ jsonrpc: "2.0", ...p }) + "\\n");
process.stdin.setEncoding("utf8");
process.stdin.on("data", (chunk) => {
  buffer += chunk;
  const lines = buffer.split("\\n");
  buffer = lines.pop() || "";
  for (const line of lines) {
    let m; try { m = JSON.parse(line); } catch { continue; }
    if (!m.method) continue;
    if (m.method === "initialize") write({ id: m.id, result: { protocolVersion: 1, agentInfo: { name: "p572-fake", version: "0.93.0" }, agentCapabilities: { loadSession: true, _meta: { authStatus: {} } } } });
    else if (m.method === "session/new") write({ id: m.id, result: { sessionId: sid, commands: [], configOptions: [{ id: "model", label: "Model", currentValue: "sonnet", options: [{ id: "sonnet", label: "Sonnet" }] }] } });
    else if (m.method === "session/load") { sid = m.params?.sessionId || sid; write({ id: m.id, result: { configOptions: [] } }); }
    else if (m.method === "session/prompt") {
      const text = (m.params?.prompt || []).map((b) => b?.text || "").join("");
      require("fs").writeFileSync(require("path").join(${JSON.stringify(stateDir)}, "token-" + (text.match(/\\[who ([a-z]+)\\]/) || [, "x"])[1]), process.env.OYSTERUN_CAPABILITY_TOKEN || "");
      if (text.includes("[limit]")) {
        // "[chunk]": the bridge first streams the limit text as a reply chunk, then refuses the prompt.
        if (text.includes("[chunk]")) write({ method: "session/update", params: { sessionId: sid, update: { sessionUpdate: "agent_message_chunk", messageId: "msg_p572_limit_" + Date.now(), content: { type: "text", text: "You've hit your weekly limit · resets 1am (Asia/Taipei)" } } } });
        setTimeout(() => write({ id: m.id, error: { code: -32603, message: "Internal error: You've hit your weekly limit · resets 1am (Asia/Taipei)" } }), 20);
      }
      else {
        write({ method: "session/update", params: { sessionId: sid, update: { sessionUpdate: "agent_message_chunk", messageId: "msg_p572_" + Date.now(), content: { type: "text", text: "P572-OK" } } } });
        write({ method: "session/update", params: { sessionId: sid, update: { sessionUpdate: "usage_update", used: 1, size: 2, cost: { amount: 0.001, currency: "USD" }, _meta: { "_claude/origin": { kind: "human" } } } } });
        setTimeout(() => write({ id: m.id, result: { stopReason: "end_turn" } }), 5);
      }
    } else if (Object.prototype.hasOwnProperty.call(m, "id")) write({ id: m.id, result: {} });
  }
});
process.stdin.on("end", () => process.exit(0));
`);
chmodSync(fakeRunner, 0o755);

const originalConfigDir = process.env.OYSTERUN_CONFIG_DIR;
process.env.OYSTERUN_CONFIG_DIR = configDir;
const { writeConfig } = await import(`./config.mjs?p572=${Date.now()}`);
const { hashDashboardPassword } = await import(`./dashboard-password.mjs?p572=${Date.now()}`);
const { getRouteCMatrixSQLiteStoragePath } = await import("./routec-matrix-sqlite-store.mjs");
const { readCompletedTurnFromSQLite } = await import("./completed-turn-service.mjs");
const { writeProviderModelParams } = await import("./provider-model-params.mjs");
writeProviderModelParams({ provider_models: { claude: { models: [{
  id: "sonnet", reasoningEffortOptions: ["auto", "low", "medium", "high"], defaultReasoningEffort: "high",
}] } } }, { configDir });
writeConfig({
  dashboard_user: "admin",
  dashboard_password_hash: hashDashboardPassword(dashboardPassword),
  default_browse_path: browseRoot,
  device_id: "p572-boundary-host",
  device_token: ["p572", "boundary", "credential"].join("-"),
  cloud_registration_state: "registered",
});
if (originalConfigDir === undefined) delete process.env.OYSTERUN_CONFIG_DIR;
else process.env.OYSTERUN_CONFIG_DIR = originalConfigDir;
const matrixJsonPath = join(configDir, "matrix", "homeserver.db");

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
let host = null;
async function startHost(label, extraEnv = {}) {
  const logs = [];
  const childEnv = { ...process.env };
  for (const key of Object.keys(childEnv)) if (key.startsWith("OYSTERUN_")) delete childEnv[key];
  Object.assign(childEnv, {
    PATH: `${binDir}:${process.env.PATH || ""}`,
    HOME: testRoot,
    CODEX_HOME: join(testRoot, ".codex"),
    OYSTERUN_CONFIG_DIR: configDir,
    OYSTERUN_PORT: String(port),
    OYSTERUN_ROUTEC_MATRIX_STORAGE_PATH: matrixJsonPath,
    OYSTERUN_ROUTEC_MATRIX_MEDIA_ROOT: join(configDir, "matrix", "media"),
    OYSTERUN_BOUNDARY_TEST: "1",
    OYSTERUN_REPO_ROOT: join(__dirname, ".."),
    OYSTERUN_TEST_CLAUDE_ACP_RUNNER_PATH: fakeRunner,
    ...extraEnv,
  });
  const child = spawn(process.execPath, ["server.mjs"], { cwd: __dirname, env: childEnv, stdio: ["ignore", "pipe", "pipe"] });
  child.stdout.on("data", (chunk) => logs.push(chunk.toString()));
  child.stderr.on("data", (chunk) => logs.push(chunk.toString()));
  const baseUrl = `http://127.0.0.1:${port}`;
  await waitFor(`${label} health`, async () => (await fetch(`${baseUrl}/health`)).ok);
  const login = await requestJson(baseUrl, "/auth/login", { method: "POST", body: { username: "admin", password: dashboardPassword } });
  assert.equal(login.status, 200, JSON.stringify(login.body));
  return { child, logs, baseUrl, token: login.body.token };
}
async function stopHost() {
  if (!host || host.child.exitCode !== null) return;
  const exited = new Promise((resolve) => host.child.once("exit", resolve));
  host.child.kill("SIGTERM");
  await exited;
}


const snapshot = async (sessionId) => (await requestJson(host.baseUrl, `/session/snapshot?session_id=${encodeURIComponent(sessionId)}`, { token: host.token })).body;
const state = async (label, sessionId) => {
  const snap = await snapshot(sessionId);
  const lc = snap.provider_lifecycle || {};
  const rows = (await requestJson(host.baseUrl, "/sessions/collection?view=running", { token: host.token })).body.session_rows || [];
  const row = rows.find((r) => r.session_id === sessionId) || {};
  console.log(`P572 ${label}: lifecycle state=${lc.state} active=${lc.active} terminal=${lc.terminal}; outbox=${JSON.stringify((snap.outbox || []).map((m) => m.state))}; row active=${row.provider_lifecycle_active} activity=${row.provider_activity}; bg=${JSON.stringify(snap.claude_background_work && { replying: snap.claude_background_work.replying, still: snap.claude_background_work.still_working })}`);
};
const rowsOf = (sessionId) => {
  const db = new Database(getRouteCMatrixSQLiteStoragePath(matrixJsonPath), { readonly: true, fileMustExist: true });
  try {
    return db.prepare(`SELECT semantic_type, content_json FROM matrix_events WHERE type = 'm.room.message' AND json_extract(content_json, '$."org.oysterun.semantic.v1".host_session_id') = ? ORDER BY stream_seq ASC`).all(sessionId)
      .map((r) => { const c = JSON.parse(r.content_json); const sem = c["org.oysterun.semantic.v1"] || {}; return `${r.semantic_type}/${sem.lifecycle || sem.semantic_lifecycle || ""}: ${String(c.body).replace(/\n/g, " ").slice(0, 110)}`; });
  } finally { db.close(); }
};
const start = async (name) => {
  const r = await requestJson(host.baseUrl, "/session/start", { method: "POST", token: host.token,
    body: { agent_id: `p572-${name}`, agent_folder: agentFolder, session_name: `P572 ${name}`, provider: "claude", model: "sonnet", reasoning_effort: "auto", permission_mode: "bypassPermissions" } });
  assert.equal(r.status, 200, JSON.stringify(r.body));
  return r.body.session_id;
};
const { chromium } = await import("playwright");
const LIMIT = "You've hit your weekly limit · resets 1am (Asia/Taipei)";
const replying = async (sessionId) => (await snapshot(sessionId)).claude_background_work?.replying === true;
const lifecycle = async (sessionId) => (await snapshot(sessionId)).provider_lifecycle || {};
const runtimeErrors = (sessionId) => rowsOf(sessionId).filter((row) => row.startsWith("runtime.error/") && row.includes(LIMIT)).length;

let browser = null;
try {
  host = await startHost("first");
  const b = await start("b");
  const a = await start("a");
  browser = await chromium.launch();
  const page = await (await browser.newContext({ viewport: { width: 1280, height: 800 } })).newPage();
  await page.goto(`${host.baseUrl}/app/sessions/${b}/chat`);
  await page.locator("#oysterun-host-login-password").fill(dashboardPassword);
  await page.locator("#oysterun-host-login-password").press("Enter");
  const composer = page.locator('[data-testid="oysterun-routec-floating-composer"] [contenteditable="true"]');
  await composer.waitFor({ timeout: 30_000 });
  const typing = page.locator('[data-oysterun-routec-provider-typing="true"]');
  // After the limit error: the Host turn is over and not replying, and the Chat stops showing "typing".
  const assertTurnEnded = async (label, errorsBefore) => {
    await waitFor(`${label}: limit error row`, async () => runtimeErrors(b) > errorsBefore, 30_000);
    await waitFor(`${label}: failed turn`, async () => {
      const lc = await lifecycle(b);
      return lc.terminal === true && lc.active === false && lc.state === "failed";
    }, 30_000);
    await waitFor(`${label}: Claude no longer replying`, async () => !(await replying(b)), 10_000);
    await typing.waitFor({ state: "detached", timeout: 15_000 }).catch(() => {
      throw new Error(`${label}: the Chat still shows "typing" after the limit error`);
    });
  };

  // 1. A message sent from the Chat.
  await composer.click();
  await page.keyboard.type("web [limit] [chunk] [who b]");
  await page.keyboard.press("Enter");
  await assertTurnEnded("user send", 0);
  // The existing error, with the provider's reset time, is shown in the Chat.
  await page.getByText(/Claude runtime error: Internal error: You've hit your weekly limit · resets 1am/).first().waitFor({ timeout: 15_000 });

  // 2. A Loop run.
  const loop = await requestJson(host.baseUrl, "/session/loops", { method: "POST", token: host.token,
    body: { session_id: b, interval: "1h", command_text: "loop [limit] [chunk] [who b]", start_at: new Date(Date.now() + 2000).toISOString(), enabled: true } });
  assert.equal(loop.status, 201, JSON.stringify(loop.body));
  await waitFor("loop executed", async () => rowsOf(b).some((row) => row.includes("Oysterun Loop executed")), 90_000);
  await assertTurnEnded("Loop run", 1);
  const schedule = (await requestJson(host.baseUrl, `/session/loops?session_id=${encodeURIComponent(b)}`, { token: host.token })).body.schedules?.[0] || {};
  assert.equal(schedule.enabled, true, "the Loop stays enabled");
  assert.ok(Date.parse(schedule.next_run_at) > Date.now(), `the Loop's next run is scheduled (${schedule.next_run_at})`);

  // 3. Another Session's chat send with a callback (an agent's chat send: runtime capability).
  assert.equal((await requestJson(host.baseUrl, "/session/send", { method: "POST", token: host.token, body: { session_id: a, text: "hi [who a]", nickname: "Owner" } })).status, 200);
  await waitFor("A token", async () => existsSync(join(stateDir, "token-a")) && readFileSync(join(stateDir, "token-a"), "utf8"));
  const cross = await fetch(`${host.baseUrl}/session/send`, { method: "POST", headers: {
    Authorization: `Bearer ${readFileSync(join(stateDir, "token-a"), "utf8")}`, "X-Oysterun-Capability-Auth": "runtime", "Content-Type": "application/json" },
    body: JSON.stringify({ session_id: b, text: "cross [limit] [chunk] [who b]", callback_requested: true }) });
  const crossBody = await cross.json();
  assert.equal(cross.status, 200, JSON.stringify(crossBody));
  assert.equal(crossBody.callback_requested, true);
  await assertTurnEnded("cross-Session send", 2);
  const callback = await waitFor("callback ended", async () => {
    const record = (await requestJson(host.baseUrl, `/session/callback?id=${encodeURIComponent(crossBody.callback_id)}&session_id=${encodeURIComponent(a)}`, { token: host.token })).body?.callback;
    return record && record.callback_state !== "waiting_target" && record.callback_state !== "result_ready" ? record : null;
  }, 30_000);
  assert.equal(callback.target_outcome, "delivery_failed_before_start");
  assert.ok(String(callback.failure_summary).includes(LIMIT), `the callback carries the provider's reason (${callback.failure_summary})`);
  await waitFor("the source receives the Complete message", async () =>
    rowsOf(a).some((row) => row.includes("[Oysterun Complete message]") || row.includes(LIMIT)), 30_000);

  // 4. A new message works afterwards.
  await composer.click();
  await page.keyboard.type("normal [who b]");
  await page.keyboard.press("Enter");
  await waitFor("reply to the next message", async () => rowsOf(b).some((row) => row.startsWith("message.assistant/") && row.includes("P572-OK")), 30_000);
  await typing.waitFor({ state: "detached", timeout: 15_000 });
} finally {
  await browser?.close();
  await stopHost();
  rmSync(testRoot, { recursive: true, force: true });
}
