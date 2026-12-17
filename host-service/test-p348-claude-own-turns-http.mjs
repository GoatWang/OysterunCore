// P348 R2/R3 end to end: a real Host process runs a Claude Session whose ACP runner replays recorded bridge
// 0.93.0 traces (test-fixtures/p348, 1/100 of the recorded time). Checked against committed Matrix truth:
// - background Bash: Claude's later report is saved in the same turn; the turn has one completion, after the
//   report, and its notification projection is the report; a message sent meanwhile waits for it;
// - cron and wake-up: each firing is saved as Claude's own turn (own Host turn id, its own completion and
//   notification projection, a completion row the web chat hides), after the user message that scheduled it;
// - Host restart: the session/load replay is not saved; a turn Claude starts after the restore, before any new
//   message, is saved.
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
const fixtureDir = join(__dirname, "test-fixtures", "p348");
const testRoot = mkdtempSync(join(tmpdir(), "oysterun-p348-http-"));
const configDir = join(testRoot, "config");
const browseRoot = join(testRoot, "agents");
const agentFolder = join(browseRoot, "p348-agent");
const binDir = join(testRoot, "bin");
const stateDir = join(testRoot, "runner-state");
const dashboardPassword = "p348-test-password";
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
writeFileSync(fakeRunner, `#!${process.execPath}\nrequire(${JSON.stringify(join(fixtureDir, "fake-claude-agent-acp.cjs"))});\n`);
chmodSync(fakeRunner, 0o755);

const originalConfigDir = process.env.OYSTERUN_CONFIG_DIR;
process.env.OYSTERUN_CONFIG_DIR = configDir;
const { writeConfig } = await import(`./config.mjs?p348=${Date.now()}`);
const { hashDashboardPassword } = await import(`./dashboard-password.mjs?p348=${Date.now()}`);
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
  device_id: "p348-boundary-host",
  device_token: ["p348", "boundary", "credential"].join("-"),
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
    P348_FIXTURE_DIR: fixtureDir,
    P348_STATE_DIR: stateDir,
    P348_SCALE: "0.01",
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

function openMatrix() {
  return new Database(getRouteCMatrixSQLiteStoragePath(matrixJsonPath), { readonly: true, fileMustExist: true });
}
function semanticRows(sessionId) {
  const db = openMatrix();
  try {
    return db.prepare(`SELECT event_id, room_id, semantic_type, stream_seq, origin_server_ts, content_json FROM matrix_events
      WHERE type = 'm.room.message' AND json_extract(content_json, '$."org.oysterun.semantic.v1".host_session_id') = ?
      ORDER BY stream_seq ASC`).all(sessionId).map((row) => {
      const content = JSON.parse(row.content_json);
      return { ...row, body: content.body, semantic: content["org.oysterun.semantic.v1"] || {} };
    });
  } finally {
    db.close();
  }
}
function completedTurn(sessionId, roomId, providerTurnId) {
  const db = openMatrix();
  try {
    return readCompletedTurnFromSQLite(db, { roomId, hostSessionId: sessionId, providerTurnId, observation: "live",
      getSession: (id) => ({ id, sessionName: "P348 own turns" }) });
  } finally {
    db.close();
  }
}
const runnerLog = () => existsSync(join(stateDir, "runner-log.jsonl"))
  ? readFileSync(join(stateDir, "runner-log.jsonl"), "utf8").trim().split("\n").filter(Boolean).map((line) => JSON.parse(line))
  : [];
const isTerminal = (row) => row.semantic.provider_completion_marker === "oysterun_provider_complete_message_notification_v1" &&
  row.semantic.provider_completion_state === "turn_completed";
const assistantRow = (rows, needle, predicate = () => true) =>
  rows.find((row) => row.semantic_type === "message.assistant" && String(row.body).includes(needle) && predicate(row));

try {
  host = await startHost("first");
  const start = await requestJson(host.baseUrl, "/session/start", {
    method: "POST", token: host.token,
    body: { agent_id: "p348-agent", agent_folder: agentFolder, session_name: "P348 own turns", provider: "claude",
      model: "sonnet", reasoning_effort: "auto", permission_mode: "bypassPermissions" },
  });
  assert.equal(start.status, 200, JSON.stringify(start.body));
  const sessionId = start.body.session_id;
  const send = (text) => requestJson(host.baseUrl, "/session/send", { method: "POST", token: host.token,
    body: { session_id: sessionId, text, nickname: "Owner" } });

  // 1. Background Bash: the report is the same turn; one completion, after it.
  assert.equal((await send("P348 http bg [p348 A2m_093]")).status, 200);
  await waitFor("A2m start reply", async () => assistantRow(semanticRows(sessionId), "OK, started in the background"));
  // P348 R4: the session snapshot the web chat polls carries the background work panel's rows.
  const snapshot = await waitFor("snapshot with the background task", async () => {
    const response = await requestJson(host.baseUrl, `/session/snapshot?session_id=${encodeURIComponent(sessionId)}`, { token: host.token });
    return response.body.claude_background_work?.tasks?.length ? response.body : null;
  });
  const [bgRow] = snapshot.claude_background_work.tasks;
  assert.equal(bgRow.kind, "command");
  assert.equal(bgRow.status, "running");
  assert.match(bgRow.detail.command, /time\.sleep\(120\)/);
  assert.equal(snapshot.claude_background_work.still_working, true);
  assert.equal(snapshot.claude_background_work.blocks_next_message, false);
  const unknownStop = await requestJson(host.baseUrl, "/session/background-task/stop", { method: "POST", token: host.token,
    body: { session_id: sessionId, task_id: "p348-no-such-task" } });
  assert.equal(unknownStop.status, 409);
  assert.equal(unknownStop.body.reason, "claude_background_task_not_running");
  // Without a new message, P348 still waits for the background report.

  const bgRows = await waitFor("A2m report and completion", async () => {
    const rows = semanticRows(sessionId);
    const report = assistantRow(rows, "BGA-REPORTED");
    return report && rows.some((row) => isTerminal(row) && row.semantic.provider_turn_id === report.semantic.provider_turn_id)
      ? rows : null;
  }, 30_000);
  const startReply = assistantRow(bgRows, "OK, started in the background");
  const report = assistantRow(bgRows, "BGA-REPORTED");
  const bgTurn = startReply.semantic.provider_turn_id;
  assert.equal(report.semantic.provider_turn_id, bgTurn, "the report is the same turn");
  assert.equal(report.semantic.claude_background_continuation, true);
  assert.notEqual(report.semantic.claude_initiated, true);
  const bgTerminals = bgRows.filter((row) => isTerminal(row) && row.semantic.provider_turn_id === bgTurn);
  assert.equal(bgTerminals.length, 1, "one completion for the turn");
  assert.ok(bgTerminals[0].stream_seq > report.stream_seq, "completion after the report");
  const bgCompletion = completedTurn(sessionId, report.room_id, bgTurn);
  assert.equal(bgCompletion.status, "terminal");
  assert.equal(bgCompletion.projections.last_notifiable_output_event_id, report.event_id,
    "notification and unread take the all-done message");
  assert.equal(bgCompletion.projections.last_assistant_output_event_id, report.event_id,
    "an Oysterun callback for this turn carries the all-done message");
  assert.equal((await send("P348 http while the job runs")).status, 200);
  const waitingPrompt = await waitFor("next message dispatched", async () =>
    runnerLog().find((entry) => entry.received === "session/prompt" && entry.text?.includes("while the job runs")));
  const reportEmitted = runnerLog().find((entry) => entry.emitted_text?.startsWith("BGA-REPORT"));
  assert.ok(waitingPrompt.at >= reportEmitted.at, "the next message was sent after this no-handoff case completed");
  await waitFor("queued message answered", async () => assistantRow(semanticRows(sessionId), "P348-OK"));

  { // P388: a second background command is handed off before its later report.
  assert.equal((await send("P388 handoff [p348 A2m_093]")).status, 200);
  const earlierSeq = Math.max(...bgRows.map(row => row.stream_seq));
  const handoffStart = await waitFor("handoff start reply", async () =>
    semanticRows(sessionId).find(row => row.stream_seq > earlierSeq && row.body?.includes("OK, started in the background")));
  assert.equal((await send("P388 answer while background runs")).status, 200);
  const handoffTerminal = await waitFor("handoff terminal", async () => semanticRows(sessionId).find(row =>
    isTerminal(row) && row.semantic.provider_turn_id === handoffStart.semantic.provider_turn_id));
  const newPrompt = await waitFor("handoff new prompt", async () => runnerLog().find(entry =>
    entry.received === "session/prompt" && entry.text?.includes("P388 answer")));
  assert.ok(handoffTerminal.origin_server_ts <= newPrompt.at, "earlier completion timestamp precedes provider dispatch");
  const handoffReport = await waitFor("later independent report", async () => semanticRows(sessionId).find(row =>
    row.stream_seq > handoffTerminal.stream_seq && row.body?.includes("BGA-REPORTED")));
  assert.notEqual(handoffReport.semantic.provider_turn_id, handoffStart.semantic.provider_turn_id);
  assert.equal(handoffReport.semantic.claude_initiated, true,
    "Q2: the new answer ended before the detached command reported");
  const reportTrace = runnerLog().filter(entry=>entry.emitted_text?.startsWith("BGA-REPORT")).at(-1);
  assert.ok(newPrompt.at < reportTrace.at, "next prompt dispatched before background report");

  }

  // 1b. HP-2 shape: a background subagent holds the prompt; a message sent meanwhile goes out at once, and the held
  // turn completes normally (the subagent's own tool calls in its child session are not that turn's output).
  assert.equal((await send("P348 http subagent hold [p348 subagent-hold]")).status, 200);
  await waitFor("hold start", async () => assistantRow(semanticRows(sessionId), "HOLD-STARTED"));
  await new Promise((resolve) => setTimeout(resolve, 200));
  assert.equal((await send("P348 http question during the subagent")).status, 200);
  const holdRows = await waitFor("question answered and held turn completed", async () => {
    const rows = semanticRows(sessionId);
    const started = assistantRow(rows, "HOLD-STARTED");
    return started && rows.some((row) => isTerminal(row) && row.semantic.provider_turn_id === started.semantic.provider_turn_id) &&
      rows.some((row) => row.semantic_type === "message.assistant" && row.body === "P348-OK" && row.stream_seq > started.stream_seq)
      ? rows : null;
  }, 30_000);
  const holdTurn = assistantRow(holdRows, "HOLD-STARTED").semantic.provider_turn_id;
  assert.ok(!holdRows.some((row) => row.semantic.provider_turn_id === holdTurn &&
    (row.semantic.provider_completion_state === "turn_failed" || row.semantic_type === "runtime.error")),
    "the handed-off turn is not marked failed");
  assert.ok(holdRows.some((row) => row.semantic_type === "tool.call" && String(row.body).includes("sleep 1")),
    "the subagent's own tool call is shown in the Chat");
  // Keep the following schedule scenario independent of this fixture's
  // deliberately delayed subagent report. P435 correctly keeps foreground
  // tools open longer, which makes the old cross-scenario race reproducible.
  await waitFor("held subagent report drained", async () => {
    const rows = semanticRows(sessionId);
    const report = assistantRow(rows, "HOLD-REPORT");
    return report && rows.some((row) =>
      isTerminal(row) && row.semantic.provider_turn_id === report.semantic.provider_turn_id
    ) ? rows : null;
  });

  // 2. Cron and wake-up firings are Claude's own turns.
  assert.equal((await send("P348 http schedules [p348 SC2_093]")).status, 200);
  await waitFor("schedule prompt completed before own turns", async () => {
    const rows = semanticRows(sessionId);
    const answer = assistantRow(rows, "Both tools were offered");
    return answer && rows.some((row) =>
      isTerminal(row) && row.semantic.provider_turn_id === answer.semantic.provider_turn_id
    ) ? rows : null;
  }, 30_000);
  writeFileSync(join(stateDir, "allow-sc2-own-turns"), "ready\n");
  const cronRows = await waitFor("cron and wake-up turns", async () => {
    const rows = semanticRows(sessionId);
    const own = rows.filter((row) => row.semantic.claude_initiated === true);
    const done = (needle) => {
      const row = assistantRow(own, needle);
      return row && own.some((r) => isTerminal(r) && r.semantic.provider_turn_id === row.semantic.provider_turn_id);
    };
    return done("CRON-FIRED") && done("WAKE-FIRED") ? rows : null;
  }, 30_000);
  const scheduleUser = [...cronRows].reverse().find((row) => row.semantic_type === "message.user" && row.body.includes("[p348 SC2_093]"));
  for (const marker of ["CRON-FIRED", "WAKE-FIRED"]) {
    const row = assistantRow(cronRows, marker, (r) => r.semantic.claude_initiated === true);
    assert.equal(row.semantic.provider_turn_id_kind, "host_generated_provider_turn_id");
    assert.match(row.semantic.provider_turn_id, /^claude-initiated-/);
    assert.equal(row.semantic.source_user_event_id, scheduleUser.event_id, `${marker} follows the user message in the same Chat`);
    const completion = completedTurn(sessionId, row.room_id, row.semantic.provider_turn_id);
    assert.equal(completion.status, "terminal", marker);
    assert.equal(completion.projections.last_notifiable_output_event_id, row.event_id, `${marker} notifies and marks unread`);
    const terminal = cronRows.find((r) => isTerminal(r) && r.semantic.provider_turn_id === row.semantic.provider_turn_id);
    assert.equal(terminal.semantic.claude_initiated, true, `${marker}: completion row is a completion marker, hidden by the web chat`);
    assert.equal(terminal.semantic.claude_task_source_user_event_ids, undefined, `${marker}: a schedule fire names no prompt (P360 R4)`);
  }

  // 2b. P360: the report of a background task names, on its committed completion row, the Matrix user event of the
  // prompt that started the task (Telegram routes by it); the Host's task source entry is removed after the report.
  assert.equal((await send("P360 http task source [p360 task-source]")).status, 200);
  const sourceRows = await waitFor("task report completed", async () => {
    const rows = semanticRows(sessionId);
    const report = assistantRow(rows, "P360-REPORT", (r) => r.semantic.claude_initiated === true);
    return report && rows.some((r) => isTerminal(r) && r.semantic.provider_turn_id === report.semantic.provider_turn_id) ? rows : null;
  }, 30_000);
  const sourcePrompt = [...sourceRows].reverse().find((row) => row.semantic_type === "message.user" && row.body.includes("[p360 task-source]"));
  const sourceReport = assistantRow(sourceRows, "P360-REPORT", (r) => r.semantic.claude_initiated === true);
  const sourceTerminal = sourceRows.find((r) => isTerminal(r) && r.semantic.provider_turn_id === sourceReport.semantic.provider_turn_id);
  assert.deepEqual(sourceTerminal.semantic.claude_task_source_user_event_ids, [sourcePrompt.event_id]);
  const startedRow = assistantRow(sourceRows, "P360-STARTED");
  assert.notEqual(startedRow.semantic.claude_initiated, true, "the starting reply belongs to the prompt's turn");

  // 2c. P360: a task started inside a report turn takes that turn's prompt as its source.
  assert.equal((await send("P360 http inherit [p360 inherit]")).status, 200);
  const inheritRows = await waitFor("job B report completed", async () => {
    const rows = semanticRows(sessionId);
    const report = assistantRow(rows, "P360-B-REPORT", (r) => r.semantic.claude_initiated === true);
    return report && rows.some((r) => isTerminal(r) && r.semantic.provider_turn_id === report.semantic.provider_turn_id) ? rows : null;
  }, 30_000);
  const inheritPrompt = [...inheritRows].reverse().find((row) => row.semantic_type === "message.user" && row.body.includes("[p360 inherit]"));
  for (const marker of ["P360-A-REPORT, starting B", "P360-B-REPORT"]) {
    const report = assistantRow(inheritRows, marker, (r) => r.semantic.claude_initiated === true);
    const terminal = inheritRows.find((r) => isTerminal(r) && r.semantic.provider_turn_id === report.semantic.provider_turn_id);
    assert.deepEqual(terminal.semantic.claude_task_source_user_event_ids, [inheritPrompt.event_id], marker);
  }
  const jobBTool = inheritRows.find((row) => row.semantic.tool_call_id === "toolu_p360_b");
  assert.equal(jobBTool.semantic.claude_initiated, true, "job B was started inside Claude's own turn");

  // 2d. P360 R2 (P348 decision (a) path): a background subagent holds prompt P1; P2 is sent at once (hand-off), is
  // answered and is held in turn; the subagent's report folds into P2's turn and names P1 as its source.
  assert.equal((await send("P360 http handoff [p360 handoff]")).status, 200);
  await waitFor("hand-off subagent started", async () => assistantRow(semanticRows(sessionId), "P360-HANDOFF-STARTED"));
  await new Promise((resolve) => setTimeout(resolve, 200));
  assert.equal((await send("P360 http handoff question [p360 handoff-question]")).status, 200);
  const handoffRows = await waitFor("hand-off report folded into the newer turn", async () => {
    const rows = semanticRows(sessionId);
    const report = assistantRow(rows, "P360-HANDOFF-REPORT");
    return report && rows.some((r) => isTerminal(r) && r.semantic.provider_turn_id === report.semantic.provider_turn_id) ? rows : null;
  }, 30_000);
  const handoffP1 = [...handoffRows].reverse().find((row) => row.semantic_type === "message.user" && row.body.includes("[p360 handoff]"));
  const handoffAnswer = assistantRow(handoffRows, "P360-HANDOFF-ANSWER");
  const handoffReport = assistantRow(handoffRows, "P360-HANDOFF-REPORT");
  assert.equal(handoffReport.semantic.provider_turn_id, handoffAnswer.semantic.provider_turn_id, "the report is part of P2's turn");
  assert.notEqual(handoffReport.semantic.claude_initiated, true);
  assert.equal(handoffReport.semantic.claude_background_continuation, true);
  assert.deepEqual(handoffReport.semantic.claude_task_source_user_event_ids, [handoffP1.event_id],
    "the folded report names the prompt that started the subagent");
  assert.equal(handoffAnswer.semantic.claude_task_source_user_event_ids, undefined, "P2's own answer names no task");

  // 3a. P360: a job still running when the Host restarts.
  assert.equal((await send("P360 http pending [p360 pending]")).status, 200);
  await waitFor("pending job started", async () => assistantRow(semanticRows(sessionId), "P360-PENDING-STARTED"));
  const pendingPrompt = [...semanticRows(sessionId)].reverse().find((row) => row.semantic_type === "message.user" && row.body.includes("[p360 pending]"));
  const scheduleTurn = assistantRow(cronRows, "Both tools were offered").semantic.provider_turn_id;
  assert.ok(!cronRows.some((row) => row.semantic.claude_initiated === true && row.semantic.provider_turn_id === scheduleTurn),
    "Claude's own turns never share the user turn's id, so they cannot satisfy its callback");

  // 3. Host restart: replay is not saved; a turn Claude starts before any new message is saved.
  const afterLoad = JSON.parse(readFileSync(join(fixtureDir, "SC2_093.json"), "utf8"));
  const cronStart = afterLoad.records.findIndex((record) => record.in === "session/update" &&
    record.update.sessionUpdate === "agent_message_chunk" && record.update.content?.text === "CRON-FIRED");
  let cycleStart = cronStart;
  while (cycleStart > 0 && afterLoad.records[cycleStart - 1].in === "session/update" &&
    afterLoad.records[cycleStart - 1].update.sessionUpdate === "usage_update" && !afterLoad.records[cycleStart - 1].update.cost) cycleStart -= 1;
  const cycleEnd = afterLoad.records.findIndex((record, index) => index > cronStart && record.update?.cost);
  const restartRecords = afterLoad.records.slice(cycleStart, cycleEnd + 1).map((record) =>
    record.update?.sessionUpdate === "agent_message_chunk"
      ? { ...record, update: { ...record.update, messageId: "msg_p348_after_restart", content: { type: "text", text: "P348-AFTER-RESTART" } } }
      : record);
  // P360 R6: after the restart the job started before it reports (its notification names its tool call).
  const lastT = restartRecords.at(-1).t;
  restartRecords.push(
    { t: lastT + 1, in: "_claude/sdkMessage", message: { type: "system", subtype: "task_notification", task_id: "b-p360-pending",
      run_id: "run-p360-pending", tool_use_id: "toolu_p360_pending", status: "completed", summary: "P360 pending done" } },
    { t: lastT + 1.1, in: "session/update", update: { sessionUpdate: "agent_message_chunk", messageId: "msg_p360_pending_report",
      content: { type: "text", text: "P360-PENDING-REPORT" } } },
    { t: lastT + 1.2, in: "session/update", update: { sessionUpdate: "usage_update", used: 1, size: 2,
      cost: { amount: 0.001, currency: "USD" },
      _meta: { "_claude/origin": { kind: "task-notification", producer: "session-task", runId: "run-p360-pending" } } } },
  );
  writeFileSync(join(stateDir, "after-load.json"), JSON.stringify({ records: restartRecords }));
  const beforeRestart = semanticRows(sessionId).length;
  await stopHost();
  host = await startHost("restarted", { P348_REPLAY_LABEL: "SL2_093" });
  const restartRows = await waitFor("own turn after restart", async () => {
    const rows = semanticRows(sessionId);
    const row = assistantRow(rows, "P348-AFTER-RESTART");
    return row && rows.some((r) => isTerminal(r) && r.semantic.provider_turn_id === row.semantic.provider_turn_id) ? rows : null;
  }, 30_000);
  const afterRestart = assistantRow(restartRows, "P348-AFTER-RESTART");
  assert.equal(afterRestart.semantic.claude_initiated, true);
  const pendingRows = await waitFor("pending job reported after the restart", async () => {
    const rows = semanticRows(sessionId);
    const report = assistantRow(rows, "P360-PENDING-REPORT", (r) => r.semantic.claude_initiated === true);
    return report && rows.some((r) => isTerminal(r) && r.semantic.provider_turn_id === report.semantic.provider_turn_id) ? rows : null;
  }, 30_000);
  const pendingReport = assistantRow(pendingRows, "P360-PENDING-REPORT", (r) => r.semantic.claude_initiated === true);
  const pendingTerminal = pendingRows.find((r) => isTerminal(r) && r.semantic.provider_turn_id === pendingReport.semantic.provider_turn_id);
  assert.deepEqual(pendingTerminal.semantic.claude_task_source_user_event_ids, [pendingPrompt.event_id],
    "a report after a Host restart still names the prompt that started the task");
  const newRows = restartRows.slice(beforeRestart);
  assert.ok(!newRows.some((row) => row.semantic_type === "message.user"), "no new user message was sent");
  assert.ok(!newRows.some((row) => String(row.body).includes("LOST-REPORTED")), "the session/load replay is not saved");
  console.log("P348 Claude's own turns end-to-end checks PASS");
} catch (error) {
  console.error(host?.logs?.join("").slice(-12_000));
  throw error;
} finally {
  await stopHost();
  rmSync(testRoot, { recursive: true, force: true });
}
