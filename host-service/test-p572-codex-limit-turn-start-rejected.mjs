// P572 follow-up (Verifier 2, 2026-11-15): a Codex usage-limit error must end the turn. As Codex reports it (the turn
// is accepted, then fails with the limit error), through a message sent from the Chat and a Loop run: the turn ends,
// the Chat stops showing "typing", the error is shown and the Loop stays scheduled. When Codex refuses turn/start
// itself, the message fails with its reason and the turn ends; the next message is not held back but answered (before
// the fix it stayed "dispatching" for good: the Session kept "typing"). P576: the refusal reason is shown in the Chat as
// a runtime-error row that does not count as turn progress (the message fails, not "ambiguous"). Real Host process,
// real built pages, real Chromium, a Codex app-server stand-in.
// P452: the production-isolation guard runs before any Host module is imported.
import "./production-isolation-test-guard.mjs";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import Database from "better-sqlite3";
import { chromium } from "playwright";

const __dirname = dirname(fileURLToPath(import.meta.url));
assert.ok(existsSync(join(__dirname, "../dev/client/web-chat/dist/index.html")), "build the web chat first (the Host serves its dist)");
const testRoot = mkdtempSync(join(tmpdir(), "oysterun-p572-codex-"));
const configDir = join(testRoot, "config");
const browseRoot = join(testRoot, "agents");
const agentFolder = join(browseRoot, "p572-codex");
const binDir = join(testRoot, "bin");
const dashboardPassword = "p572-codex-password";
for (const dir of [agentFolder, binDir]) mkdirSync(dir, { recursive: true });
const LIMIT = "You've hit your usage limit. Try again at 3:00 PM.";

// Fake `codex app-server`: a turn/start whose text contains "[limit]" is refused before the turn is accepted (the
// usage-limit answer); any other turn answers "P572-CODEX-OK".
const codex = join(binDir, "codex");
writeFileSync(codex, `#!${process.execPath}
if (process.argv[2] !== "app-server") { process.stdout.write("codex-cli 0.163.0\\n"); process.exit(0); }
const write = (payload) => process.stdout.write(JSON.stringify(payload) + "\\n");
const respond = (id, result) => write({ jsonrpc: "2.0", id, result });
let buffer = "", threadSeq = 0, turnSeq = 0;
process.stdin.setEncoding("utf8");
process.stdin.on("data", (chunk) => {
  buffer += chunk;
  const lines = buffer.split("\\n");
  buffer = lines.pop() || "";
  for (const line of lines) {
    let message; try { message = JSON.parse(line); } catch { continue; }
    const { id, method, params } = message;
    if (!method || !Object.prototype.hasOwnProperty.call(message, "id")) continue;
    if (method === "thread/start") { respond(id, { thread: { id: "p572-thread-" + (++threadSeq) } }); continue; }
    if (method === "thread/resume") { respond(id, { thread: { id: params.threadId }, initialTurnsPage: { data: [] } }); continue; }
    if (method === "turn/start") {
      const text = (params.input || []).map((part) => part.text || "").join("");
      if (text.includes("[refuse]")) { write({ jsonrpc: "2.0", id, error: { code: -32603, message: ${JSON.stringify(LIMIT)} } }); continue; }
      const threadId = params.threadId, turnId = "p572-turn-" + (++turnSeq);
      if (text.includes("[limit]")) {
        // A usage limit as Codex reports it: the turn is accepted, then fails with the limit error.
        respond(id, { turn: { id: turnId, status: "inProgress" } });
        setTimeout(() => write({ jsonrpc: "2.0", method: "turn/started", params: { threadId, turn: { id: turnId, status: "inProgress" } } }), 5);
        setTimeout(() => write({ jsonrpc: "2.0", method: "error", params: { threadId, turnId, willRetry: false, error: { message: ${JSON.stringify(LIMIT)}, codexErrorInfo: "usageLimitExceeded" } } }), 10);
        setTimeout(() => write({ jsonrpc: "2.0", method: "turn/completed", params: { threadId, turn: { id: turnId, status: "failed", error: { message: ${JSON.stringify(LIMIT)} } } } }), 15);
        continue;
      }
      respond(id, { turn: { id: turnId, status: "inProgress" } });
      setTimeout(() => write({ jsonrpc: "2.0", method: "turn/started", params: { threadId, turn: { id: turnId, status: "inProgress" } } }), 5);
      setTimeout(() => write({ jsonrpc: "2.0", method: "item/completed", params: { threadId, turnId, item: { id: "msg-" + turnId, type: "agentMessage", text: "P572-CODEX-OK" } } }), 10);
      setTimeout(() => write({ jsonrpc: "2.0", method: "turn/completed", params: { threadId, turn: { id: turnId, status: "completed" } } }), 15);
      continue;
    }
    respond(id, method === "model/list" ? { data: [] } : {});
  }
});
process.stdin.on("end", () => process.exit(0));
`);
chmodSync(codex, 0o755);

const originalConfigDir = process.env.OYSTERUN_CONFIG_DIR;
process.env.OYSTERUN_CONFIG_DIR = configDir;
const { writeConfig } = await import(`./config.mjs?p572c=${Date.now()}`);
const { hashDashboardPassword } = await import(`./dashboard-password.mjs?p572c=${Date.now()}`);
const { getRouteCMatrixSQLiteStoragePath } = await import("./routec-matrix-sqlite-store.mjs");
const { writeProviderModelParams } = await import("./provider-model-params.mjs");
writeProviderModelParams({ provider_models: { codex: { models: [{ id: "gpt-5.4", reasoningEffortOptions: ["low", "high"], defaultReasoningEffort: "low" }] } } }, { configDir });
writeConfig({
  dashboard_user: "admin",
  dashboard_password_hash: hashDashboardPassword(dashboardPassword),
  default_browse_path: browseRoot,
  device_id: "p572-codex-host",
  device_token: ["p572", "codex", "credential"].join("-"),
  cloud_registration_state: "registered",
  codex_command: codex,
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
async function requestJson(path, options = {}) {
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
const rowsOf = (sessionId) => {
  const db = new Database(getRouteCMatrixSQLiteStoragePath(matrixJsonPath), { readonly: true, fileMustExist: true });
  try {
    return db.prepare(`SELECT semantic_type, content_json FROM matrix_events WHERE type = 'm.room.message'
      AND json_extract(content_json, '$."org.oysterun.semantic.v1".host_session_id') = ? ORDER BY stream_seq ASC`).all(sessionId)
      .map((row) => `${row.semantic_type}: ${String(JSON.parse(row.content_json).body).replace(/\n/g, " ")}`);
  } finally {
    db.close();
  }
};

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
});
const host = spawn(process.execPath, ["server.mjs"], { cwd: __dirname, env: childEnv, stdio: ["ignore", "pipe", "pipe"] });
const hostLogs = [];
host.stdout.on("data", (chunk) => hostLogs.push(chunk.toString()));
host.stderr.on("data", (chunk) => hostLogs.push(chunk.toString()));

let browser = null;
try {
  await waitFor("Host health", async () => (await fetch(`${baseUrl}/health`)).ok);
  const login = await requestJson("/auth/login", { method: "POST", body: { username: "admin", password: dashboardPassword } });
  assert.equal(login.status, 200, JSON.stringify(login.body));
  const token = login.body.token;
  const start = await requestJson("/session/start", { method: "POST", token, body: {
    agent_id: "p572-codex", agent_folder: agentFolder, session_name: "P572 Codex", provider: "codex",
    model: "gpt-5.4", reasoning_effort: "low", approval_policy: "never" } });
  assert.equal(start.status, 200, JSON.stringify(start.body));
  const sessionId = start.body.session_id;
  globalThis.__p572SessionId = sessionId;
  globalThis.__p572Token = token;
  const lifecycle = async () =>
    (await requestJson(`/session/snapshot?session_id=${encodeURIComponent(sessionId)}`, { token })).body.provider_lifecycle || {};
  const limitRows = () => rowsOf(sessionId).filter((row) => row.includes("usage limit")).length;

  browser = await chromium.launch();
  const page = await (await browser.newContext({ viewport: { width: 1280, height: 800 } })).newPage();
  await page.goto(`${baseUrl}/app/sessions/${sessionId}/chat`);
  await page.locator("#oysterun-host-login-password").fill(dashboardPassword);
  await page.locator("#oysterun-host-login-password").press("Enter");
  const composer = page.locator('[data-testid="oysterun-routec-floating-composer"] [contenteditable="true"]');
  await composer.waitFor({ timeout: 30_000 });
  const typing = page.locator('[data-oysterun-routec-provider-typing="true"]');
  const assertTurnEnded = async (label, limitRowsBefore) => {
    await waitFor(`${label}: the limit error is recorded`, async () => limitRows() > limitRowsBefore, 30_000);
    await waitFor(`${label}: the turn ended`, async () => {
      const lc = await lifecycle();
      return lc.active === false && lc.terminal === true && lc.state === "failed";
    }, 30_000);
    await typing.waitFor({ state: "detached", timeout: 15_000 }).catch(() => {
      throw new Error(`${label}: the Chat still shows "typing" after the limit error`);
    });
  };

  // 1. A message sent from the Chat.
  await composer.click();
  await page.keyboard.type("Summarize the round [limit]");
  await page.keyboard.press("Enter");
  await assertTurnEnded("user send", 0);
  await page.getByText(/usage limit\. Try again at 3:00 PM/).first().waitFor({ timeout: 15_000 });

  // 2. A Loop run.
  const loop = await requestJson("/session/loops", { method: "POST", token,
    body: { session_id: sessionId, interval: "1h", command_text: "Loop check [limit]", start_at: new Date(Date.now() + 2000).toISOString(), enabled: true } });
  assert.equal(loop.status, 201, JSON.stringify(loop.body));
  await waitFor("Loop executed", async () => rowsOf(sessionId).some((row) => row.includes("Oysterun Loop executed")), 90_000);
  await assertTurnEnded("Loop run", 1);
  const schedule = (await requestJson(`/session/loops?session_id=${encodeURIComponent(sessionId)}`, { token })).body.schedules?.[0] || {};
  assert.equal(schedule.enabled, true, "the Loop stays enabled");
  assert.ok(Date.parse(schedule.next_run_at) > Date.now(), `the Loop's next run is scheduled (${schedule.next_run_at})`);

  // 3. Codex refuses turn/start itself (-32603: the adapter cannot tell whether the turn started). The turn still
  // ends and the Session is not left busy.
  const runtimeErrorTextBefore = await page.getByText(/Codex runtime error: You've hit your usage limit\. Try again at 3:00 PM/).count();
  const outboxBefore = (await requestJson(`/session/snapshot?session_id=${encodeURIComponent(sessionId)}`, { token })).body.outbox?.length || 0;
  await composer.click();
  await page.keyboard.type("Refused start [refuse]");
  await page.keyboard.press("Enter");
  await waitFor("refused start: the turn ended", async () => {
    const snap = (await requestJson(`/session/snapshot?session_id=${encodeURIComponent(sessionId)}`, { token })).body;
    const lc = snap.provider_lifecycle || {};
    return (snap.outbox?.length || 0) > outboxBefore && lc.active === false && lc.terminal === true;
  }, 30_000);
  await typing.waitFor({ state: "detached", timeout: 15_000 }).catch(() => {
    throw new Error('refused start: the Chat still shows "typing"');
  });
  // P576: the refusal reason is shown in the Chat like any provider error, and it did not count as turn progress: the
  // refused message failed (it is not "ambiguous", which a message with progress becomes).
  await waitFor("refused start: Codex's reason is shown in the Chat", async () =>
    (await page.getByText(/Codex runtime error: You've hit your usage limit\. Try again at 3:00 PM/).count()) > runtimeErrorTextBefore, 15_000);
  const refused = (await requestJson(`/session/snapshot?session_id=${encodeURIComponent(sessionId)}`, { token })).body.outbox?.at(-1);
  assert.equal(refused?.state, "failed", `the refused message failed without progress (${JSON.stringify(refused)})`);


  // 4. A new message is answered (not held back behind the refused start).
  await composer.click();
  await page.keyboard.type("normal message");
  await page.keyboard.press("Enter");
  await waitFor("the next message is answered", async () => rowsOf(sessionId).some((row) => row.includes("P572-CODEX-OK")), 30_000);
  await typing.waitFor({ state: "detached", timeout: 15_000 });
} catch (error) {
  // What the Host shows at the failure: the Chat rows and the turn state.
  const failedSessionId = globalThis.__p572SessionId;
  if (failedSessionId) {
    console.log("P572 rows:", JSON.stringify(rowsOf(failedSessionId).slice(-8)));
    const db = new Database(getRouteCMatrixSQLiteStoragePath(matrixJsonPath), { readonly: true, fileMustExist: true });
    try {
      const all = db.prepare("SELECT type, semantic_type, content_json FROM matrix_events ORDER BY stream_seq DESC LIMIT 12").all();
      console.log("P572 all rows:", JSON.stringify(all.map((r) => { const c = JSON.parse(r.content_json || "{}"); return [r.type, r.semantic_type, (c["org.oysterun.semantic.v1"] || {}).host_session_id, String(c.body || "").slice(0, 80)]; })));
    } finally { db.close(); }
    const snapshot = await fetch(`${baseUrl}/session/snapshot?session_id=${encodeURIComponent(failedSessionId)}`, {
      headers: { Authorization: `Bearer ${globalThis.__p572Token}` } }).then((r) => r.json()).catch(() => ({}));
    const lc = snapshot.provider_lifecycle || {};
    console.log("P572 lifecycle:", JSON.stringify({ state: lc.state, active: lc.active, terminal: lc.terminal }));
    console.log("P572 host log:", hostLogs.join("").split("\n").filter((line) => /runtime|error|turn|limit|codex/i.test(line)).slice(-25).join("\n"));
    console.log("P572 outbox:", JSON.stringify((snapshot.outbox || []).map((m) => [m.state, m.error])).slice(0, 400));
  }
  throw error;
} finally {
  await browser?.close();
  const exited = new Promise((resolve) => host.once("exit", resolve));
  host.kill("SIGTERM");
  await exited;
  rmSync(testRoot, { recursive: true, force: true });
}
